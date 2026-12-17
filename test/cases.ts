/**
 * A workspace made of every case that could break an ID. It is written into a temporary folder and not kept as files:
 * some of these names cannot be checked out on every system, and the folders need a repository of their own.
 */
export const CASES: Record<string, string> = {
  ".git/HEAD": "",
  "package.json": '{"name":"ids-root","private":true}', "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n  - "apps/*"\n', "run.ts": "console.log(1);\n",
  "packages/core/package.json": '{"name":"@ids/core","exports":{".":"./dist/index.js"}}',
  "packages/core/src/index.ts": 'export { named } from "./cases.js";\nexport * from "./OrderService.js";\n',
  "packages/core/src/cases.ts": `
export const Foo = { a: 1 } as const; export type Foo = typeof Foo;
export class Tool { static create() { return new Tool(); } create() {} #secret = 1; get size() { return this.#secret; } set size(v) {} [Symbol.iterator]() {} [ Symbol.toStringTag ] = "x";
  'quoted-name'() {} 'plain'() {} 12 = 1; constructor(private readonly dep?: string) {} static { Tool.create(); } [key: string]: any }
export interface Call { (x: number): string; new (x: number): Call; [k: string]: any; "a|b#c": number; run(): void; run(x: number): void }
export interface Merged { a: number } export interface Merged { b: number }
export class Both { x = 1 } export namespace Both { export const x = 2; export interface Inner { y: 1 } export namespace Deep { export const z = 1 } }
export interface Shape { x: number } export namespace Shape { export const x = 2 }
export enum Color { Red, 'dark-blue' } export namespace Color { export function parse() {} }
export function make() {} export namespace make { export const version = 1 }
export function over(a: string): void; export function over(a: number): void; export function over(a: any) {}
export const arrow = () => 1, expr = function () {}, memoed = memo(() => 1), Klass = class { go() {} };
export const { left, inner: { right }, ...rest } = load(), [first] = list();
export const api = { get() {}, deep: { put() {} } };
let counter = 0; counter++;
export default function named() { function local() {} class Hidden {} }
declare global { interface Window { ids: 1 } }
declare module "some-lib" { interface Theme { c: 1 } }
declare module "some-lib" { interface Theme { d: 1 } }
declare function memo(f: any): any; declare function load(): any; declare function list(): any;
`,
  // A constant object with code is a type, its code entries static members. Data, references and spreads are none.
  "packages/core/src/objects.ts": `
export const userService = { load(id: number) { return this.save(id); }, save: async (u: unknown) => u, other: function () {}, get size() { return 1; }, set size(v: number) {},
  base: "/api", [Symbol.iterator]() {}, 'dark-blue'() {}, helper, renamed: helper, ...plain, deep: { put() {} } };
const frozen = Object.freeze({ run() {} });
export const asConst = { go: () => 1 } as const, sat = ({ go() {} }) satisfies object, cast = { go() {} } as Record<string, () => void>;
export const plain = { a: 1, b: [1, 2], handler: helper };
export let loose = { go() {} }; export var old = { go() {} };
export const made = () => ({ go() {} });
export const Same = { make() {} }; export type Same = typeof Same;
export interface Paired { make(): void } export const Paired = { make() {} };
export namespace Inside { export const inner = { go() {} }; }
function helper() {}
`,
  "packages/core/src/anon-service.ts": "export default { fetch() { return 1; }, name: 'svc' };\n",
  "packages/core/src/service.cjs": "module.exports = { load() {}, save: function () {}, helper, limit: 3 };\nfunction helper() {}\n",
  "packages/core/src/list.cjs": "module.exports = { helper };\nfunction helper() {}\n",
  "packages/core/src/OrderService.ts":"export class OrderService { run() { return helper(); } }\nexport function helper() { return 1; }\n",
  "packages/core/src/order.service.ts": "export class OrderService { run() {} }\n",
  "packages/core/src/anon-class.ts": "export default class { a() {} }\n", "packages/core/src/anon-arrow.ts": "export default () => 42;\n", "packages/core/src/anon-object.ts": "export default { a: 1 };\n",
  "packages/core/src/legacy.js": "function Old(){}\nOld.prototype.go = function(){};\nexports.run = function(){};\nexports.limit = 3;\nexports.Old = Old;\n", "packages/core/src/legacy.d.ts": "export function run(): void;\nexport const limit: number;\n",
  "packages/core/src/whole.cjs": "module.exports = function start() {};\n",
  // Only a declaration file drops its `.d`: `legacy.d.js` is code of a module of its own.
  "packages/core/src/legacy.d.js": "exports.other = function(){};\n",
  "packages/core/src/Cart.ts": "export const Cart = () => 1;\nexport interface Props { a: 1 }\n",
  "packages/core/src/we#ird%25.ts": "export const w = 1;\n", "packages/core/src/Cäfe.ts": "export const c = 1;\n",
  "packages/core/src/OrderList.ts": "export const rows = 1;\n", "packages/core/src/OrderList.vue": '<script setup lang="ts">\nimport { rows } from "./OrderList";\ninterface Props { a: number }\nconst props = defineProps<Props>();\nfunction go() {}\n</script>\n<template><b @click="go">{{ rows }}</b></template>\n',
  // Notes, signs and generated files change no ID; and a line in a string is no note.
  "packages/core/src/notes.ts": '// @ai keep="Kept on purpose" role="tool"\nexport function kept() {}\n/** @deprecated Use kept. */\nexport function old() {\n  // TODO: remove\n}\nexport const text = `\n// @ai keep="A line of text"\n`;\n',
  "packages/core/src/client.generated.ts": "export const generatedClient = 1;\n", "packages/core/src/__generated__/schema.ts": "// @generated\nexport type Schema = 1;\n",
  "packages/core/test/Cart.test.ts": 'import { Cart } from "../src/Cart.js";\nCart();\n',
  "packages/a/package.json": '{"name":"twin"}', "packages/a/src/index.ts": "export const t = 1;\n", "packages/b/package.json": '{"name":"twin"}', "packages/b/src/index.ts": "export const t = 1;\n",
  "packages/nameless/package.json": "{}", "packages/nameless/src/index.ts": "export const n = 1;\n",
  "apps/web/package.json": '{"name":"web"}', "apps/web/app/(shop)/page.tsx": "export default function Page() { return <a/>; }\n", "apps/web/app/orders/[id]/page.tsx": "export default function Page() { return <b/>; }\n", "apps/web/app/(admin)/users/page.tsx": "export default () => <i/>;\n",
};

/**
 * The forms in which code names something declared elsewhere, each with one relation it must give: a positive control per
 * form. Relations are written as in relations.test.ts, `kind from -> to`, members first, then types. Read in
 * docs/mapping.md, "Relations"; what no form here covers is listed there under "Not covered".
 */
export const REFERENCES: { form: string; files: Record<string, string>; gives: string[] }[] = [
  { form: "call, new, and a method of what was made", files: { "a.ts": "export function f() {}\nexport class C { m() {} }", "b.ts": "import { f, C } from './a';\nexport function g() { f(); new C().m(); }" }, gives: ["call b#g -> a#f", "call b#g -> a#C.m", "call b -> a#C 2"] },
  { form: "typeof x", files: { "a.ts": "export const config = { port: 1 };", "b.ts": "import { config } from './a';\nexport type Config = typeof config;\nexport function f(c: typeof config.port) {}" }, gives: ["use b#f -> a#config", "use b#Config -> a"] },
  { form: "keyof typeof x", files: { "a.ts": "export const LEVELS = { low: 1 };", "b.ts": "import { LEVELS } from './a';\nexport type Level = keyof typeof LEVELS;" }, gives: ["use b#Level -> a"] },
  { form: "satisfies, as and <T>", files: { "a.ts": "export interface Shape { size: number }", "b.ts": "import type { Shape } from './a';\nexport const box = { size: 1 } satisfies Shape;\nexport const cast = {} as Shape;\nexport const old = <Shape>{};" }, gives: ["use b#box -> a#Shape.size", "use b -> a#Shape 4"] },
  { form: 'obj["name"] and T["name"]', files: { "a.ts": "export class Tool { static make() {} size = 1 }\nexport interface Order { total: number }", "b.ts": "import { Tool, type Order } from './a';\nexport function f(t: Tool) { Tool['make'](); return t[\"size\"]; }\nexport type Total = Order['total'];" }, gives: ["call b#f -> a#Tool.make(static)", "use b#f -> a#Tool.size", "use b#Total -> a#Order 2"] },
  { form: "merged declarations: interface with interface, class with namespace", files: { "a.ts": "export interface Box { a: number }\nexport interface Box { b: number }\nexport class Tool {}\nexport namespace Tool { export const v = 1; }", "b.ts": "import { Box, Tool } from './a';\nexport const box: Box = { a: 1, b: 2 };\nexport function f() { return Tool.v; }" }, gives: ["use b#box -> a#Box.a", "use b#box -> a#Box.b", "use b#f -> a#Tool.v(static)"] },
  { form: "module augmentation", files: { "a.ts": "export interface Options { a: number }", "b.ts": "import './a';\ndeclare module './a' { interface Options { extra: string } }\nexport {};", "c.ts": "import type { Options } from './a';\nexport function f(x: Options) { return x.extra + x.a; }" }, gives: ['use c#f -> b#["./a"].Options.extra', "use c#f -> a#Options.a"] },
  { form: "getter and setter", files: { "a.ts": "export class Tool { #v = 1; get size() { return this.#v; } set size(v) { this.#v = v; } }", "b.ts": "import { Tool } from './a';\nexport function f(t: Tool) { t.size = 2; return t.size; }" }, gives: ["use b#f -> a#Tool.size 2", "use a#Tool.size -> a#Tool.#v 2"] },
  { form: "dynamic import()", files: { "a.ts": "export function load() {}\nexport default function main() {}", "b.ts": "export async function f() { const m = await import('./a'); m.load(); m.default(); }" }, gives: ["call b#f -> a#load", "call b#f -> a#main", "use b -> a"] },
  { form: "JSX with spread", files: { "a.tsx": "export interface Props { order: string }\nexport function Row(p: Props) { return <p />; }", "b.tsx": "import { Row, type Props } from './a';\nexport function List(p: Props) { return <Row {...p} />; }" }, gives: ["call b#List -> a#Row"] },
  { form: "decorators, with and without arguments", files: { "a.ts": "export function Component(o: object) { return (c: unknown) => {}; }\nexport function Input() { return (t: unknown, k: unknown) => {}; }\nexport function sealed(c: unknown) {}", "b.ts": "import { Component, Input, sealed } from './a';\n@Component({ selector: 'x' }) @sealed\nexport class View { @Input() name = ''; }" }, gives: ["call b#View.name -> a#Input", "call b#View -> a 3"] },
  { form: "export * from, and export * as", files: { "a.ts": "export function helper() {}", "index.ts": "export * from './a';\nexport * as ns from './a';", "b.ts": "import { helper, ns } from './index';\nexport function f() { helper(); ns.helper(); }" }, gives: ["call b#f -> a#helper 2"] },
  { form: "default export: function, class, value, and passed on", files: { "a.ts": "export default function run() {}", "k.ts": "export default class Cart { add() {} }", "e.ts": "const value = 1;\nexport default value;", "i.ts": "export { default as Run } from './a';", "b.ts": "import go from './a';\nimport Cart from './k';\nimport v from './e';\nimport { Run } from './i';\nexport function f() { go(); Run(); new Cart().add(); return v; }" }, gives: ["call b#f -> a#run 2", "call b#f -> k#Cart.add", "use b#f -> e#value"] },
  { form: "super and its members", files: { "a.ts": "export class Base { constructor() {} run() {} }", "b.ts": "import { Base } from './a';\nexport class Sub extends Base { constructor() { super(); } override run() { super.run(); } }" }, gives: ["call b#Sub.constructor -> a#Base.constructor", "call b#Sub.run -> a#Base.run", "inherit b#Sub -> a#Base"] },
  { form: "computed keys and default values", files: { "a.ts": "export const KEY = 'k';\nexport const LIMIT = 3;", "b.ts": "import { KEY, LIMIT } from './a';\nexport const o = { [KEY]: 1 };\nexport function f(n = LIMIT) { return n; }" }, gives: ["use b#o -> a#KEY", "use b#f -> a#LIMIT"] },
  { form: "import = require and export =", files: { "a.ts": "namespace Lib { export function go() {} }\nexport = Lib;", "b.ts": "import Lib = require('./a');\nexport function f() { Lib.go(); }" }, gives: ["call b#f -> a#Lib.go(static)"] },
  { form: "enum members, also of a const enum", files: { "a.ts": "export enum Color { Red }\nexport const enum Flag { On = 1 }", "b.ts": "import { Color, Flag } from './a';\nexport function f() { return Color.Red + Flag.On; }" }, gives: ["use b#f -> a#Color.Red", "use b#f -> a#Flag.On"] },
  { form: "types in templates, constraints and guards", files: { "a.ts": "export type Kind = 'a';\nexport interface Entity { id: string }", "b.ts": "import type { Kind, Entity } from './a';\nexport type Event = `on${Kind}`;\nexport function find<T extends Entity>(x: T) { return x.id; }" }, gives: ["use b#Event -> a#Kind", "use b#find -> a#Entity.id"] },
  { form: "a function passed on, not called", files: { "a.ts": "export function done() {}", "b.ts": "import { done } from './a';\nexport function f() { setTimeout(done); }" }, gives: ["use b#f -> a#done"] },
  { form: "a class expression and its methods", files: { "a.ts": "export const Klass = class { go() {} };", "b.ts": "import { Klass } from './a';\nexport function f() { new Klass().go(); }" }, gives: ["call b#f -> a#Klass.go"] },
  { form: "a method of an interface", files: { "a.ts": "export interface Repo { save(): void }", "b.ts": "import type { Repo } from './a';\nexport function f(r: Repo) { r.save(); }" }, gives: ["call b#f -> a#Repo.save"] },
];

/**
 * What find_usages answers (konzept/07, 6.4, V10), each case as the project before and the answer after: the users of
 * `symbol` as `direct`, `indirect` and `possible` counts (production/tests), the IDs it lists without their package, and
 * what its note must say. Read in src/query/answers.ts.
 */
export const USAGES: {
  form: string; files: Record<string, string>; symbol: string;
  users: [direct: [number, number], indirect: [number, number], possible: [number, number]];
  usedBy?: string[]; possible?: string[]; implementations?: string[]; note?: string[]; state?: "exact" | "lowerBound";
}[] = [
  {
    form: "a call through an interface reaches the class only as possible",
    files: { "repo.ts": "export interface Repo { save(): void }", "sql.ts": "import type { Repo } from './repo';\nexport class SqlRepo implements Repo { save() {} }", "run.ts": "import type { Repo } from './repo';\nexport function run(r: Repo) { r.save(); }\nexport function twice(r: Repo) { r.save(); r.save(); }" },
    symbol: "SqlRepo.save", users: [[0, 0], [0, 0], [2, 0]], usedBy: [], possible: ["run#twice via repo#Repo.save", "run#run via repo#Repo.save"], note: ["reach it through repo#Repo.save", "No relation in the project leads to it"],
  },
  {
    form: "the member of the interface has its callers, and names what implements it",
    files: { "repo.ts": "export interface Repo { save(): void }", "sql.ts": "import type { Repo } from './repo';\nexport class SqlRepo implements Repo { save() {} }", "run.ts": "import type { Repo } from './repo';\nexport function run(r: Repo) { r.save(); }" },
    symbol: "Repo.save", users: [[1, 0], [0, 0], [0, 0]], usedBy: ["run#run"], implementations: ["sql#SqlRepo.save"], state: "lowerBound",
  },
  {
    form: "an override: calls on the base type are possible for it",
    files: { "a.ts": "export class A { save() {} }\nexport class B extends A { override save() {} }\nexport function f(a: A) { a.save(); }\nexport function g(b: B) { b.save(); }" },
    symbol: "B.save", users: [[1, 0], [0, 0], [1, 0]], usedBy: ["a#g"], possible: ["a#f via a#A.save"],
  },
  {
    form: "an object written for a type uses the properties of the interface; with code it is a holder, its entries are members",
    files: { "opts.ts": "export interface Options { onSave(): void; size: number }", "use.ts": "import type { Options } from './opts';\nexport const options: Options = { onSave() {}, size: 1 };" },
    symbol: "Options.onSave", users: [[1, 0], [0, 0], [0, 0]], usedBy: ["use#options.onSave(static)"],
  },
  {
    form: "a symbol that only a barrel passes on has no users, and is public",
    files: { "package.json": '{"name":"p","exports":"./src/index.ts"}', "src/index.ts": "export * from './helper';", "src/helper.ts": "export function helper() {}" },
    symbol: "src/helper#helper", users: [[0, 0], [0, 0], [0, 0]], usedBy: [], note: ["No relation in the project leads to it", "Exported by its package"],
  },
  {
    form: "code at the top of a module is a user, and passes nothing on",
    files: { "a.ts": "export function f() {}", "b.ts": "import { f } from './a';\nf();\nexport const x = 1;", "c.ts": "import { x } from './b';\nexport function g() { return x; }" },
    symbol: "f", users: [[1, 0], [0, 0], [0, 0]], usedBy: ["b#~top"],
  },
  {
    form: "indirect users follow the relations backwards, tests counted apart",
    files: {
      "src/a.ts": "export function f() {}\nexport function g() { f(); }\nexport function h() { g(); }", "src/b.ts": "import { h } from './a';\nexport class K { run() { h(); } }",
      "test/a.test.ts": "import { f, g } from '../src/a';\nexport function check() { f(); g(); }",
    },
    symbol: "f", users: [[1, 1], [2, 0], [0, 0]], usedBy: ["src/a#g", "test/a.test#check test"],
  },
  {
    // One entry per user, file and kind: the name and the constructor are two.
    form: "a type is used where its name stands and where its constructor is called",
    files: { "a.ts": "export class Cart { constructor() {} }", "b.ts": "import { Cart } from './a';\nexport function make(): Cart { return new Cart(); }" },
    symbol: "Cart", users: [[1, 0], [0, 0], [0, 0]], usedBy: ["b#make", "b#make"],
  },
];

/**
 * Positive controls for forms that are easy to get wrong, each with what it must give and, where a wrong relation is
 * likely, what it must not. Kept apart from REFERENCES, which has one form of reference each.
 */
export const CONTROLS: { form: string; files: Record<string, string>; gives: string[]; not?: string[] }[] = [
  { form: "table[key]() with a key of known strings", files: { "a.ts": "export interface Handlers { add(): void; remove(): void; other(): void }", "b.ts": "import type { Handlers } from './a';\nexport function f(h: Handlers, key: 'add' | 'remove') { h[key](); }" }, gives: ["call b#f -> a#Handlers.add", "call b#f -> a#Handlers.remove"], not: ["call b#f -> a#Handlers.other"] },
  { form: "table[key]() with any key: the key is used, not called", files: { "a.ts": "export const KEY = 'x';\nexport const table: Record<string, () => void> = {};", "b.ts": "import { KEY, table } from './a';\nexport function f() { table[KEY](); }" }, gives: ["use b#f -> a#KEY", "use b#f -> a#table"], not: ["call b#f -> a#KEY", "call b#f -> a#table"] },
  { form: "(c ? a : b).run()", files: { "a.ts": "export class A { run() {} }\nexport class B { run() {} }", "b.ts": "import { A, B } from './a';\nexport function f(c: boolean, a: A, b: B) { (c ? a : b).run(); }" }, gives: ["call b#f -> a#A.run", "call b#f -> a#B.run"] },
  { form: "this in static methods and fields", files: { "a.ts": "export class A { static make() { this.helper(); } static helper() {} static made = this.make(); field = this.go(); go() { return 1; } }" }, gives: ["call a#A.make(static) -> a#A.helper(static)", "call a#A.made(static) -> a#A.make(static)", "call a#A.field -> a#A.go"] },
  { form: "this in function () {} and in () => {}", files: { "a.ts": "export class A { m() {} run() { const f = () => this.m(); [1].map(function (this: any) { this.m(); }); f(); } }" }, gives: ["call a#A.run -> a#A.m"], not: ["call a#A.run -> a#A.m 2"] },
  { form: "as, !, satisfies and <T> around what is called", files: { "a.ts": "export class X { m() {} }\nexport interface T { m(): void }\nexport function fn<V>() {}", "b.ts": "import { X, type T, fn } from './a';\nexport function f(x: unknown, y: X | undefined) { (x as X).m(); y!.m(); (new X() satisfies T).m(); fn<string>(); }" }, gives: ["call b#f -> a#X.m 3", "call b#f -> a#fn"] },
  { form: "(await load()).save()", files: { "a.ts": "export class Doc { save() {} }\nexport async function load() { return new Doc(); }", "b.ts": "import { load } from './a';\nexport async function f() { (await load()).save(); }" }, gives: ["call b#f -> a#Doc.save", "call b#f -> a#load"] },
  { form: "a function only as a value", files: { "a.ts": "export function f() {}", "b.ts": "import { f } from './a';\nexport const routes = { handler: f };" }, gives: ["use b#routes -> a#f"], not: ["call b#routes -> a#f"] },
  { form: "(await import()).log()", files: { "log.ts": "export function log() {}", "b.ts": "export async function f() { (await import('./log')).log(); }" }, gives: ["call b#f -> log#log"] },
  // Run, the module that imports it fails; the compiler takes the first, and so does the model.
  { form: "two export * with the same name", files: { "a.ts": "export function x() {}", "c.ts": "export function x() {}", "i.ts": "export * from './a';\nexport * from './c';", "b.ts": "import { x } from './i';\nexport function f() { x(); }" }, gives: ["call b#f -> a#x"], not: ["call b#f -> c#x"] },
  { form: "export { f as \"public-name\" }", files: { "a.ts": "function f() {}\nexport { f as 'public-name' };", "b.ts": "import { 'public-name' as g } from './a';\nexport function h() { g(); }" }, gives: ["call b#h -> a#f"] },
  { form: "export * as model, passed on", files: { "a.ts": "export function f() {}", "i.ts": "export * as model from './a';", "j.ts": "export { model } from './i';", "b.ts": "import { model } from './j';\nexport function g() { model.f(); }" }, gives: ["call b#g -> a#f"] },
  { form: "default import of a component, function and class", files: { "Card.tsx": "export default function Card() { return <p />; }", "K.tsx": "export default class Panel { render() { return null; } }", "b.tsx": "import Card from './Card';\nimport Panel from './K';\nexport function List() { return <div><Card /><Panel /></div>; }" }, gives: ["call b#List -> Card#Card", "call b -> K#Panel"] },
  { form: "memo(W) with W declared apart", files: { "node_modules/react/package.json": '{"name":"react","types":"index.d.ts"}', "node_modules/react/index.d.ts": "export function memo<T>(c: T): T;", "a.tsx": "import { memo } from 'react';\nfunction W() { return <p />; }\nexport const Memo = memo(W);", "b.tsx": "import { Memo } from './a';\nexport function List() { return <Memo />; }" }, gives: ["call b#List -> a#Memo", "use a#Memo -> a#W"] },
  { form: "a class field that holds an arrow function", files: { "a.ts": "export class A { go = () => {}; }", "b.ts": "import { A } from './a';\nexport function f() { new A().go(); }" }, gives: ["call b#f -> a#A.go"] },
  { form: "an inherited and an overridden method", files: { "a.ts": "export class A { save() {} }\nexport class B extends A {}\nexport class C extends A { override save() {} }", "b.ts": "import { B, C } from './a';\nexport function f() { new B().save(); new C().save(); }" }, gives: ["call b#f -> a#A.save", "call b#f -> a#C.save"] },
  { form: "a local interface with the name of one elsewhere", files: { "a.ts": "export interface Repo { load(): void }", "b.ts": "interface Repo { load(): void }\nexport function f(r: Repo) { r.load(); }" }, gives: ["call b#f -> b#Repo.load"], not: ["call b#f -> a#Repo.load"] },
  { form: "calls without a name: make()(), IIFE, api?.opt?.()", files: { "a.ts": "export function make() { return () => {}; }\nexport interface Api { opt?: () => void }", "b.ts": "import { make, type Api } from './a';\nexport function f(api?: Api) { make()(); (function () {})(); (() => 1)(); api?.opt?.(); }" }, gives: ["call b#f -> a#make", "call b#f -> a#Api.opt"], not: ["call b#f -> a#make 2"] },
  { form: "250 calls give one relation that counts 250", files: { "a.ts": "export function f() {}", "b.ts": `import { f } from './a';\nexport function g() {\n${"  f();\n".repeat(250)}}` }, gives: ["call b#g -> a#f 250"] },
  { form: "names with umlauts", files: { "a.ts": "export function größe() { return 1; }\nexport class Maß { wert() {} }", "b.ts": "import { größe, Maß } from './a';\nexport function f() { größe(); new Maß().wert(); }" }, gives: ["call b#f -> a#größe", "call b#f -> a#Maß.wert"] },
  { form: "jsconfig.json with baseUrl", files: { "jsconfig.json": '{"compilerOptions":{"baseUrl":"."}}', "lib/a.js": "export function f() {}", "b.js": "import { f } from 'lib/a';\nexport function g() { f(); }" }, gives: ["call b#g -> lib/a#f"] },
];

/**
 * Objects as holders: a constant object with code at the top of a module is a type, its code entries are static members
 * (docs/mapping.md, "What becomes what"). Each case with what it must give and, where a wrong relation is likely, what not.
 */
// Edges between types count the relations of their members too: `call b -> a#svc 3` are three calls of its members.
export const OBJECTS: { form: string; files: Record<string, string>; gives: string[]; not?: string[] }[] = [
  { form: "methods, functions and accessors of an object", files: { "a.ts": "export const userService = { load(id: number) { return id; }, save: async (u: unknown) => u, other: function () {}, get size() { return 1; }, base: '/api' };", "b.ts": "import { userService } from './a';\nexport function f() { userService.load(1); userService.save(1); userService.other(); return userService.size + userService.base.length; }" }, gives: ["call b#f -> a#userService.load(static)", "call b#f -> a#userService.save(static)", "call b#f -> a#userService.other(static)", "use b#f -> a#userService.size(static)", "call b -> a#userService 3", "use b -> a#userService 2"] },
  { form: "this in a method of an object", files: { "a.ts": "export const svc = { load() { return this.save(); }, save() { return 1; } };" }, gives: ["call a#svc.load(static) -> a#svc.save(static)"] },
  { form: "an entry that names a function leads to it", files: { "a.ts": "function helper() {}\nexport function loadUser() {}\nexport const svc = { helper, load: loadUser, go() {} };", "b.ts": "import { svc } from './a';\nexport function f() { svc.helper(); svc.load(); }" }, gives: ["call b#f -> a#helper", "call b#f -> a#loadUser"], not: ["call b -> a#svc", "use b -> a#svc"] },
  { form: "an entry that names a function outside: the object is what is seen", files: { "a.ts": "import { Command } from 'not-installed';\nexport const Icons = { logo: Command, gitHub: () => 1 };", "b.ts": "import { Icons } from './a';\nexport function f() { Icons.logo(); Icons.gitHub(); }" }, gives: ["call b#f -> a#Icons.gitHub(static)", "use b -> a#Icons"] },
  { form: "an object without code: what it names leads there, and the object stays a field", files: { "a.ts": "function load() {}\nexport const save = () => 1;\nexport const api = { load, save: save, limit: 3 } as const;", "b.ts": "import { api } from './a';\nexport function f() { api.load(); api.save(); return api.limit; }" }, gives: ["call b#f -> a#load", "call b#f -> a#save", "use b#f -> a#api"], not: ["call b -> a#api"] },
  { form: "an entry that names a function by a property leads to it, when it lies in the project", files: { "a.ts": "import { Command } from 'not-installed';\nexport class Http { get() { return 1; } }\nexport const http = new Http();\nconst helpers = { trim() {} };\nexport const api = { get: http.get, trim: helpers.trim, run: Command.run, limit: 3 };\nexport const svc = { get: http.get, go() {} };\nexport enum State { Initial }\nexport const store = { state: State.Initial };", "b.ts": "import { api, svc, store } from './a';\nexport function f() { api.get(); api.trim(); svc.get(); }\nexport function g() { api.run(); }\nexport function h() { return store.state; }" }, gives: ["call b#f -> a#Http.get 2", "call b#f -> a#helpers.trim(static)", "call b#g -> a#api", "use b#h -> a#store"], not: ["call b#f -> a#api", "call b -> a#svc", "use b#h -> a#State.Initial"] },
  { form: "an entry that names a value does not lead to it: the object holds what may change", files: { "a.ts": "const initial = 0;\nconst defaults = { size: 1 };\nexport const store = { state: initial, initial, options: defaults, limit: 3 };", "b.ts": "import { store } from './a';\nexport function h() { return store.state; }\nexport function i() { return store.initial; }\nexport function k() { return store.options; }" }, gives: ["use b#h -> a#store", "use b#i -> a#store", "use b#k -> a#store"], not: ["use b#h -> a#initial", "use b#i -> a#initial", "use b#k -> a#defaults"] },
  { form: "an entry that names an object with code or a module leads there", files: { "a.ts": "import * as strings from './strings';\nconst helpers = { trim() {} };\nexport const api = { helpers, h: helpers, strings, s: strings };", "strings.ts": "export function pad() {}", "b.ts": "import { api } from './a';\nexport function f() { api.helpers.trim(); }\nexport function g() { api.h.trim(); }\nexport function m() { api.strings.pad(); }\nexport function n() { api.s.pad(); }" }, gives: ["call b#f -> a#helpers.trim(static)", "call b#g -> a#helpers.trim(static)", "call b#m -> strings#pad", "call b#n -> strings#pad"], not: ["use b#f -> a#api", "use b#g -> a#api", "use b#m -> a#api", "use b#n -> a#api"] },
  { form: "an entry whose type is unknown leads there, a data object does not, with any or without", files: { "a.ts": "import { createSelector } from 'reselect';\nconst selectA = createSelector(x => x);\nconst raw = { size: 1 };\nconst loose: any = { size: 1 };\nexport const sel = { a: selectA, raw, loose };", "b.ts": "import { sel } from './a';\nexport function f(s: object) { return sel.a(s); }\nexport function g() { return sel.raw; }\nexport function h() { return sel.loose; }" }, gives: ["call b#f -> a#selectA", "use b#g -> a#sel", "use b#h -> a#sel"], not: ["call b#f -> a#sel", "use b#f -> a#sel", "use b#g -> a#raw", "use b#h -> a#loose"] },
  { form: "export = { … } with code", files: { "a.ts": "function helper() {}\nexport = { load() { return 1; }, save: function () {}, helper, limit: 3 };", "b.ts": "import a = require('./a');\nexport function run() { a.load(); a.save(); a.helper(); return a.limit; }" }, gives: ["call b#run -> a#load", "call b#run -> a#save", "call b#run -> a#helper", "use b -> a"], not: ["call b#run -> a#~export", "use b#run -> a#~export"] },
  { form: "module.exports names a function by a property", files: { "a.js": "const helpers = { trim() {} };\nmodule.exports = { trim: helpers.trim, limit: 3 };", "b.js": "const a = require('./a');\nfunction run() { a.trim(); }\nrun();" }, gives: ["call b#run -> a#helpers.trim(static)"] },
  { form: "an object in a let names nothing for good", files: { "a.ts": "function load() {}\nexport let api = { load };", "b.ts": "import { api } from './a';\nexport function f() { api.load(); }" }, gives: ["call b#f -> a#api"], not: ["call b#f -> a#load"] },
  { form: "a loader is no code: the object loads the module", files: { "a.ts": "export const routes = { home: () => import('./home') };\nexport const app = { home: () => import('./home'), go() {} };", "home.ts": "export default 1;", "b.ts": "import { routes, app } from './a';\nexport function f() { routes.home(); app.home(); app.go(); }" }, gives: ["call b#f -> a#routes", "call b#f -> a#app.go(static)", "call b -> a#app 2", "use a#app -> home", "use a -> home"], not: ["call b#f -> a#app.home(static)"] },
  { form: "what a spread brings leads where it is declared", files: { "a.ts": "const base = { shared() {} };\nexport const svc = { ...base, own() {} };", "b.ts": "import { svc } from './a';\nexport function f() { svc.shared(); svc.own(); }" }, gives: ["call b#f -> a#base.shared(static)", "call b#f -> a#svc.own(static)", "call b -> a#svc", "use b -> a#svc"], not: ["call b -> a#svc 2"] },
  { form: "the object as a whole", files: { "a.ts": "export const svc = { go() {} };", "b.ts": "import { svc } from './a';\nfunction register(x: unknown) {}\nexport function f() { register(svc); }" }, gives: ["use b -> a#svc"] },
  { form: "nested objects and what a function makes stay as they were", files: { "a.ts": "export const api = { deep: { put() {} }, go() {} };\nexport const make = () => ({ go() {} });", "b.ts": "import { api, make } from './a';\nexport function f() { api.deep.put(); make().go(); }" }, gives: ["call b -> a#api", "call b#f -> a#make 2"], not: ["call b#f -> a#api.go(static)"] },
  { form: "an object of data only stays a member", files: { "a.ts": "export const config = { port: 1, list: [1], run: () => 1 } as const;\nexport const data = { port: 1 };", "b.ts": "import { data } from './a';\nexport function f() { return data.port; }" }, gives: ["use b#f -> a#data"] },
  { form: "a type of the same name", files: { "a.ts": "export const Same = { make() { return 1; } };\nexport type Same = typeof Same;", "b.ts": "import { Same } from './a';\nexport function f(s: Same) { return Same.make() + s.make(); }" }, gives: ["call b#f -> a#Same.make(static) 2", "use b -> a#Same"] },
  { form: "the same names in two objects of one file", files: { "a.ts": "export const one = { go() {} }, two = { go() {} };", "b.ts": "import { one, two } from './a';\nexport function f() { one.go(); two.go(); }" }, gives: ["call b#f -> a#one.go(static)", "call b#f -> a#two.go(static)"] },
  { form: "export default of an object", files: { "a.ts": "export default { fetch() { return 1; } };", "b.ts": "import worker from './a';\nexport function f() { return worker.fetch(); }" }, gives: ["call b#f -> a#default.fetch(static)"] },
  { form: "module.exports = { … } with code", files: { "a.js": "module.exports = { load() { return 1; }, save: function () {}, helper, limit: 3 };\nfunction helper() {}", "b.js": "const a = require('./a');\nfunction run() { a.load(); a.save(); a.helper(); return a.limit; }\nrun();" }, gives: ["call b#run -> a#load", "call b#run -> a#save", "call b#run -> a#helper"] },
];

const NG = 'import { Component, Directive, Pipe, NgModule, Input, Output, EventEmitter, signal } from "@angular/core";\n';

/**
 * What an Angular template names, each form with the relations it must give and those it must not. `~template` of a class is
 * where they start; a component or directive the template uses is a relation between the types.
 */
export const ANGULAR: { form: string; files: Record<string, string>; gives: string[]; not?: string[] }[] = [
  { form: "a component used only in a template", files: { "a.ts": `${NG}@Component({ selector: "app-row", template: "" }) export class Row {}`, "b.ts": `${NG}@Component({ selector: "app-list", template: "<app-row></app-row>" }) export class List {}` }, gives: ["call b#List -> a#Row"] },
  { form: "an attribute directive", files: { "a.ts": `${NG}@Directive({ selector: "[appHi]" }) export class Hi {}`, "b.ts": `${NG}@Component({ selector: "app-list", template: "<p appHi>x</p>" }) export class List {}` }, gives: ["call b#List -> a#Hi"] },
  { form: "a structural directive written with *", files: { "a.ts": `${NG}@Directive({ selector: "[appIf]" }) export class AppIf { @Input() appIf = false; }`, "b.ts": `${NG}@Component({ selector: "app-list", template: '<p *appIf="on">x</p>' }) export class List { on = true; }` }, gives: ["call b#List -> a#AppIf", "use b#List.~template -> a#AppIf.appIf", "use b#List.~template -> b#List.on"] },
  { form: "a pipe", files: { "a.ts": `${NG}@Pipe({ name: "money" }) export class Money { transform(v: number) { return v; } }`, "b.ts": `${NG}@Component({ selector: "app-list", template: "{{ total | money }}" }) export class List { total = 1; }` }, gives: ["call b#List -> a#Money", "use b#List.~template -> b#List.total"] },
  { form: '(click)="save()"', files: { "b.ts": `${NG}@Component({ selector: "app-list", template: '<button (click)="save()">Save</button>' }) export class List { save() {} }` }, gives: ["call b#List.~template -> b#List.save"], not: ["use b#List.~template -> b#List.save"] },
  { form: "{{ total }} and further steps of a known type", files: { "a.ts": "export interface Order { customer: { name: string } }", "b.ts": `${NG}import type { Order } from "./a";\n@Component({ selector: "app-list", template: "{{ total }} {{ order.customer.name }}" }) export class List { total = 1; order!: Order; }` }, gives: ["use b#List.~template -> b#List.total", "use b#List.~template -> b#List.order", "use b#List.~template -> a#Order.customer"] },
  { form: "a signal: count()", files: { "b.ts": `${NG}@Component({ selector: "app-list", template: "{{ count() }}" }) export class List { count = signal(0); }` }, gives: ["call b#List.~template -> b#List.count"] },
  { form: "an inherited member", files: { "a.ts": "export class Base { greet() {} }", "b.ts": `${NG}import { Base } from "./a";\n@Component({ selector: "app-list", template: '<b (click)="greet()">x</b>' }) export class List extends Base {}` }, gives: ["call b#List.~template -> a#Base.greet"] },
  { form: "@for with its local variable", files: { "b.ts": `${NG}@Component({ selector: "app-list", template: "@for (o of orders; track o) { {{ o }} {{ $index }} }" }) export class List { orders: number[] = []; o = 1; $index = 2; }` }, gives: ["use b#List.~template -> b#List.orders"], not: ["use b#List.~template -> b#List.o", "use b#List.~template -> b#List.$index"] },
  { form: "@if (…; as x)", files: { "b.ts": `${NG}@Component({ selector: "app-list", template: "@if (user(); as u) { {{ u }} }" }) export class List { user() { return 1; } u = 2; }` }, gives: ["call b#List.~template -> b#List.user"], not: ["use b#List.~template -> b#List.u"] },
  { form: "@let", files: { "b.ts": `${NG}@Component({ selector: "app-list", template: "@let n = count(); {{ n }}" }) export class List { count() { return 1; } n = 2; }` }, gives: ["call b#List.~template -> b#List.count"], not: ["use b#List.~template -> b#List.n"] },
  { form: "#ref", files: { "b.ts": `${NG}@Component({ selector: "app-list", template: "<input #box> {{ box.value }}" }) export class List { box = 2; }` }, gives: [], not: ["use b#List.~template -> b#List.box"] },
  { form: "ng-template let-row", files: { "b.ts": `${NG}@Component({ selector: "app-list", template: "<ng-template let-row><b>{{ row }}</b></ng-template> {{ other }}" }) export class List { row = 2; other = 3; }` }, gives: ["use b#List.~template -> b#List.other"], not: ["use b#List.~template -> b#List.row"] },
  { form: "two classes with one selector, told apart by the imports of the component", files: { "a.ts": `${NG}@Component({ selector: "app-row", template: "" }) export class Row {}`, "c.ts": `${NG}@Component({ selector: "app-row", template: "" }) export class OtherRow {}`, "b.ts": `${NG}import { Row } from "./a";\nconst PARTS = [Row];\n@Component({ selector: "app-list", imports: [PARTS], template: "<app-row />" }) export class List {}` }, gives: ["call b#List -> a#Row"], not: ["call b#List -> c#OtherRow"] },
  { form: "two classes with one selector, told apart through the modules", files: { "a.ts": `${NG}@Component({ selector: "app-row", template: "" }) export class Row {}`, "c.ts": `${NG}@Component({ selector: "app-row", template: "" }) export class OtherRow {}\n@NgModule({ declarations: [OtherRow], exports: [OtherRow] }) export class RowModule {}\n@NgModule({ exports: [RowModule] }) export class SharedModule {}`, "b.ts": `${NG}import { SharedModule } from "./c";\n@Component({ selector: "app-list", template: "<app-row />", standalone: false }) export class List {}\n@NgModule({ declarations: [List], imports: [SharedModule] }) export class ListModule {}` }, gives: ["call b#List -> c#OtherRow"], not: ["call b#List -> a#Row"] },
  { form: "two classes with one selector and nothing to tell them apart", files: { "a.ts": `${NG}@Component({ selector: "app-row", template: "" }) export class Row {}`, "c.ts": `${NG}@Component({ selector: "app-row", template: "" }) export class OtherRow {}`, "b.ts": `${NG}@Component({ selector: "app-list", template: "<app-row />" }) export class List {}` }, gives: [], not: ["call b#List -> a#Row", "call b#List -> c#OtherRow"] },
  { form: "[order] with and without an alias, (saved) as an output", files: { "a.ts": `${NG}@Component({ selector: "app-row", template: "" }) export class Row { @Input() order = 0; @Input({ alias: "item" }) entry = 0; @Output() saved = new EventEmitter<number>(); }`, "b.ts": `${NG}@Component({ selector: "app-list", template: '<app-row [order]="1" [item]="2" (saved)="done($event)" />' }) export class List { done(n: number) {} }` }, gives: ["use b#List.~template -> a#Row.order", "use b#List.~template -> a#Row.entry", "use b#List.~template -> a#Row.saved", "call b#List.~template -> b#List.done"] },
  { form: "mat-button, *ngIf and an element with a hyphen that nobody declares", files: { "b.ts": `${NG}@Component({ selector: "app-list", template: '<button mat-button *ngIf="on">x</button><my-thing></my-thing>' }) export class List { on = true; }` }, gives: ["use b#List.~template -> b#List.on"] },
];

/**
 * Places that send an HTTP request, each case with every entry it must give, written as in http.test.ts:
 * `client VERB path @ member :line`, a verb or path in braces when it is the source text of an expression, `(open)` for
 * `baseKnown: false`. Read in docs/mapping.md, "Outgoing HTTP calls".
 */
export const HTTP: { form: string; files: Record<string, string>; gives: string[] }[] = [
  // fetch
  { form: "fetch with a text", files: { "a.ts": 'export function load() { return fetch("/api/orders"); }' }, gives: ["fetch GET /api/orders @ a#load :1"] },
  { form: "fetch with a method", files: { "a.ts": 'export function add() {\n  return fetch("/api/orders", { method: "post", body: "{}" });\n}' }, gives: ["fetch POST /api/orders @ a#add :2"] },
  { form: "fetch with a method from a variable", files: { "a.ts": 'export function send(m: string) { return fetch("/api/orders", { method: m }); }' }, gives: ["fetch {m} /api/orders @ a#send :1"] },
  { form: "fetch with options that may hold the method", files: { "a.ts": 'export function send(o: RequestInit) { return fetch("/api/orders", { ...o }); }\nexport function again(o: RequestInit) { return fetch("/api/orders", o); }' }, gives: ["fetch {{ ...o }} /api/orders @ a#send :1", "fetch {o} /api/orders @ a#again :2"] },
  { form: "a template with a placeholder", files: { "a.ts": "export const load = (id: number) => fetch(`/api/orders/${id}`);" }, gives: ["fetch GET /api/orders/${id} @ a#load :1"] },
  { form: "a concatenation", files: { "a.ts": 'export const lines = (id: number) => fetch("/api/orders/" + id + "/lines");' }, gives: ["fetch GET /api/orders/${id}/lines @ a#lines :1"] },
  { form: "a constant from another file, three levels deep", files: { "c.ts": 'const ROOT = "/api";\nexport const API = `${ROOT}/v1`;', "b.ts": 'import { API } from "./c";\nexport const ORDERS = API + "/orders";', "a.ts": 'import { ORDERS } from "./b";\nexport const load = (id: number) => fetch(`${ORDERS}/${id}`);' }, gives: ["fetch GET /api/v1/orders/${id} @ a#load :2"] },
  { form: "a constant more than three levels deep stays a placeholder", files: { "a.ts": 'const A = "/a";\nconst B = `${A}/b`;\nconst C = `${B}/c`;\nconst D = `${C}/d`;\nexport const load = () => fetch(`${D}/e`);' }, gives: ["fetch GET ${A}/b/c/d/e (open) @ a#load :5"] },
  { form: "a property of an object stays a placeholder", files: { "env.ts": 'export const environment = { apiUrl: "https://api.example.com" };', "a.ts": 'import { environment } from "./env";\nexport const load = () => fetch(`${environment.apiUrl}/orders`);' }, gives: ["fetch GET ${environment.apiUrl}/orders (open) @ a#load :2"] },
  { form: "a local constant is followed, a variable is not", files: { "a.ts": "export function load(id: number) {\n  const url = `/api/orders/${id}`;\n  let other = '/api/other';\n  fetch(other);\n  return fetch(url);\n}" }, gives: ["fetch GET {other} @ a#load :4", "fetch GET /api/orders/${id} @ a#load :5"] },
  { form: "fetch(url) with a parameter", files: { "a.ts": "export function load(url: string) { return fetch(url); }" }, gives: ["fetch GET {url} @ a#load :1"] },
  { form: "fetch(request): the request has its own method", files: { "a.ts": "export function pass(request: Request) { return fetch(request); }" }, gives: ["fetch {request} {request} @ a#pass :1"] },
  { form: "fetch(new Request(…))", files: { "a.ts": 'export function remove() { return fetch(new Request("/api/orders/1", { method: "DELETE" })); }' }, gives: ["fetch DELETE /api/orders/1 @ a#remove :1"] },
  { form: "a function of our own called fetch", files: { "a.ts": 'function fetch(path: string) { return path; }\nexport const load = () => fetch("/api/orders");', "b.ts": 'import { fetch } from "./c";\nexport const again = () => fetch("/api/orders");', "c.ts": "export function fetch(path: string) { return path; }" }, gives: [] },
  { form: "a parameter called fetch", files: { "a.ts": 'export function load(fetch: (path: string) => void) { fetch("/api/orders"); }' }, gives: [] },
  { form: "window.fetch, globalThis.fetch and self.fetch", files: { "a.ts": 'export function load() {\n  window.fetch("/api/a");\n  globalThis.fetch("/api/b");\n  self.fetch("/api/c");\n}' }, gives: ["fetch GET /api/a @ a#load :2", "fetch GET /api/b @ a#load :3", "fetch GET /api/c @ a#load :4"] },
  { form: "a call at the top of a module", files: { "a.ts": 'fetch("/api/ping");\nexport {};' }, gives: ["fetch GET /api/ping @ a#~top :1"] },
  { form: "a call in a class, in a chain over lines", files: { "a.ts": 'export class Orders {\n  load() {\n    return window\n      .fetch("/api/orders")\n      .then(r => r.json());\n  }\n}' }, gives: ["fetch GET /api/orders @ a#Orders.load :4"] },
  { form: "a call in an object that holds code", files: { "a.ts": 'export const api = {\n  load() { return fetch("/api/orders"); },\n};' }, gives: ["fetch GET /api/orders @ a#api.load(static) :2"] },
  // xhr
  { form: "xhr.open", files: { "a.ts": 'export function save(id: number) {\n  const xhr = new XMLHttpRequest();\n  xhr.open("put", `/api/orders/${id}`);\n  xhr.send();\n}' }, gives: ["xhr PUT /api/orders/${id} @ a#save :3"] },
  { form: "open on something else is no request", files: { "a.ts": 'export function f(win: { open(a: string, b: string): void }) { win.open("GET", "/api/orders"); window.open("/api/orders", "_blank"); }' }, gives: [] },
  // Angular HttpClient
  { form: "HttpClient as a parameter of the constructor", files: { "a.ts": 'import { HttpClient } from "@angular/common/http";\nexport class Orders {\n  constructor(private readonly http: HttpClient) {}\n  load(id: number) { return this.http.get<unknown>(`/api/orders/${id}`); }\n  add(o: unknown) { return this.http.post("/api/orders", o); }\n  patch(id: number, o: unknown) { return this.http.request("PATCH", `/api/orders/${id}`, { body: o }); }\n}' }, gives: ["httpClient GET /api/orders/${id} @ a#Orders.load :4", "httpClient POST /api/orders @ a#Orders.add :5", "httpClient PATCH /api/orders/${id} @ a#Orders.patch :6"] },
  { form: "HttpClient by inject(), as a parameter of a function, and a request made apart", files: { "a.ts": 'import { HttpClient, HttpRequest } from "@angular/common/http";\nimport { inject } from "@angular/core";\nexport class Orders {\n  private readonly http = inject(HttpClient);\n  remove(id: number) { return this.http.delete(`/api/orders/${id}`); }\n  upload(file: Blob) {\n    const req = new HttpRequest("POST", "/api/files", file);\n    return this.http.request(req);\n  }\n}\nexport function load(http: HttpClient, url: string) { return http.get(url); }' }, gives: ["httpClient DELETE /api/orders/${id} @ a#Orders.remove :5", "httpClient POST /api/files @ a#Orders.upload :8", "httpClient GET {url} @ a#load :11"] },
  { form: "HttpClient with an interceptor in the program", files: { "a.ts": 'import { HttpClient } from "@angular/common/http";\nexport class Orders {\n  constructor(private http: HttpClient) {}\n  load() { return this.http.get("/api/orders"); }\n}', "app.ts": 'import { provideHttpClient, withInterceptors } from "@angular/common/http";\nexport const config = { providers: [provideHttpClient(withInterceptors([]))] };' }, gives: ["httpClient GET /api/orders (open) @ a#Orders.load :4"] },
  { form: "a class of our own called HttpClient, and a value of unknown origin", files: { "http.ts": "export class HttpClient { get(url: string) { return url; } }", "a.ts": 'import { HttpClient } from "./http";\nexport class Orders {\n  constructor(private http: HttpClient, private other: any) {}\n  load() { this.other.get("/api/x"); return this.http.get("/api/orders"); }\n}' }, gives: [] },
  // axios
  { form: "axios by its default import and by require", files: { "a.ts": 'import axios from "axios";\nexport async function load(id: number) {\n  await axios(`/api/orders/${id}`);\n  await axios.post("/api/orders", {});\n  return axios.request({ url: "/api/orders/1", method: "put" });\n}', "b.js": 'const axios = require("axios");\nexports.remove = () => axios({ method: "delete", url: "/api/orders/2" });' }, gives: ["axios GET /api/orders/${id} @ a#load :3", "axios POST /api/orders @ a#load :4", "axios PUT /api/orders/1 @ a#load :5", "axios DELETE /api/orders/2 @ b#remove :2"] },
  { form: "axios.create with a fixed base, from another file", files: { "api.ts": 'import axios from "axios";\nconst api = axios.create({ baseURL: "https://shop.example.com/api/" });\nexport default api;', "a.ts": 'import api from "./api";\nexport const load = (id: number) => api.get(`/orders/${id}`);\nexport const all = () => api("orders");' }, gives: ["axios GET https://shop.example.com/api/orders/${id} @ a#load :2", "axios GET https://shop.example.com/api/orders @ a#all :3"] },
  { form: "axios.create with a base that is not fixed", files: { "api.ts": 'import axios from "axios";\nexport const api = axios.create({ baseURL: process.env.API });', "a.ts": 'import { api } from "./api";\nexport const load = () => api.get("/orders");' }, gives: ["axios GET /orders (open) @ a#load :2"] },
  { form: "an interceptor on axios opens every axios call", files: { "a.ts": 'import axios from "axios";\naxios.interceptors.request.use(c => c);\nexport const load = () => axios.get("/api/orders");' }, gives: ["axios GET /api/orders (open) @ a#load :3"] },
  { form: "an interceptor on one client object opens only that one", files: { "api.ts": 'import axios from "axios";\nexport const api = axios.create({ baseURL: "/api" });\nexport const plain = axios.create({ baseURL: "/plain" });\napi.interceptors.request.use(c => c);', "a.ts": 'import { api, plain } from "./api";\nexport const load = () => api.get("/orders");\nexport const other = () => plain.get("/orders");' }, gives: ["axios GET /api/orders (open) @ a#load :2", "axios GET /plain/orders @ a#other :3"] },
  // ky and ofetch
  { form: "ky and its client objects", files: { "a.ts": 'import ky from "ky";\nconst api = ky.create({ prefixUrl: "/api" });\nconst admin = api.extend({ headers: {} });\nexport async function load() {\n  await ky.get("/api/orders");\n  await ky("/api/orders", { method: "post" });\n  await api.delete("orders/1");\n  return admin.get("users");\n}' }, gives: ["ky GET /api/orders @ a#load :5", "ky POST /api/orders @ a#load :6", "ky DELETE /api/orders/1 @ a#load :7", "ky GET /api/users @ a#load :8"] },
  { form: "ky as a property set in the constructor, with a prefix that is not fixed", files: { "a.ts": 'import ky from "ky";\nexport class Http {\n  private client: ReturnType<typeof ky.create>;\n  constructor(base: string) { this.client = ky.create({ prefix: `${base}api` }); }\n  send(method: string, url: string) { return this.client(url, { method }); }\n  songs() { return this.client.get("songs"); }\n}' }, gives: ["ky {method} {url} @ a#Http.send :5", "ky GET songs (open) @ a#Http.songs :6"] },
  { form: "ofetch and $fetch", files: { "a.ts": 'import { ofetch, $fetch } from "ofetch";\nconst api = ofetch.create({ baseURL: "/api" });\nexport async function load() {\n  await ofetch("/api/orders");\n  await $fetch("/api/orders", { method: "POST" });\n  return api("/orders/1", { method: "DELETE" });\n}' }, gives: ["ofetch GET /api/orders @ a#load :4", "ofetch POST /api/orders @ a#load :5", "ofetch DELETE /api/orders/1 @ a#load :6"] },
  // Address builders, generated clients, secrets
  { form: "an address builder of the project", files: { "config.ts": "export class ApiUrl {\n  constructor(private readonly value: string) {}\n  buildUrl(path: string) { return this.value + path; }\n}", "a.ts": 'import { HttpClient } from "@angular/common/http";\nimport { ApiUrl } from "./config";\nexport class Apps {\n  constructor(private http: HttpClient, private apiUrl: ApiUrl) {}\n  load(app: string) {\n    const url = this.apiUrl.buildUrl(`/api/apps/${app}`);\n    return this.http.get(url);\n  }\n  other(link: { href: string }) { return this.http.get(this.apiUrl.buildUrl(link.href)); }\n  words() { return this.http.get(encodeURIComponent("a/b")); }\n}' }, gives: ["httpClient GET /api/apps/${app} (open) @ a#Apps.load :7", "httpClient GET {this.apiUrl.buildUrl(link.href)} @ a#Apps.other :9", "httpClient GET {encodeURIComponent(\"a/b\")} @ a#Apps.words :10"] },
  { form: "a generated client in the form of NSwag", files: { "client.ts": '//----------------------\n// <auto-generated>\n//     Generated using the NSwag toolchain\n// </auto-generated>\n//----------------------\nimport { HttpClient } from "@angular/common/http";\nexport class ItemsClient {\n  constructor(private http: HttpClient, private baseUrl: string) {}\n  get(id: number) {\n    let url_ = this.baseUrl + "/api/Items/{id}";\n    url_ = url_.replace("{id}", encodeURIComponent("" + id));\n    url_ = url_.replace(/[?&]$/, "");\n    return this.http.request("get", url_, {});\n  }\n  list(page: number) {\n    let url_ = this.baseUrl + "/api/Items?";\n    url_ += "page=" + encodeURIComponent("" + page) + "&";\n    url_ = url_.replace(/[?&]$/, "");\n    return this.http.request("get", url_, {});\n  }\n}' }, gives: ["generated GET ${this.baseUrl}/api/Items/{id} (open) @ client#ItemsClient.get :13", "generated GET ${this.baseUrl}/api/Items (open) @ client#ItemsClient.list :19"] },
  { form: "a variable that changes otherwise is no generated address", files: { "client.ts": '// <auto-generated/>\nexport function load(id: number) {\n  let url = "/api/items";\n  url += "/" + id;\n  return fetch(url);\n}' }, gives: ["generated GET {url} @ client#load :5"] },
  { form: "a generated client in the form of hey-api", files: { "sdk.gen.ts": "// This file is auto-generated by @hey-api/openapi-ts\n\nimport { client } from './client.gen';\n\nexport class CultureService {\n    /**\n     * Gets a paginated collection of cultures.\n     */\n    public static getCulture(options?: any) {\n        return (options?.client ?? client).get({\n            security: [{ scheme: 'bearer', type: 'http' }],\n            url: '/management/api/v1/culture',\n            ...options\n        });\n    }\n\n    public static deleteCultureById(options: any) {\n        return (options.client ?? client).delete({\n            url: '/management/api/v1/culture/{id}',\n            ...options\n        });\n    }\n}\n", "client.gen.ts": "// This file is auto-generated by @hey-api/openapi-ts\nexport const client: any = {};\n" }, gives: ["generated GET /management/api/v1/culture (open) @ sdk.gen#CultureService.getCulture(static) :10", "generated DELETE /management/api/v1/culture/{id} (open) @ sdk.gen#CultureService.deleteCultureById(static) :18"] },
  { form: "user and password, query and anchor are not written", files: { "a.ts": 'export function load(user: string, pass: string, token: string, url: string, key: string) {\n  fetch("https://user:secret@api.example.com/v1/orders?key=abc#top");\n  fetch(`https://${user}:${pass}@api.example.com/v1/items?token=${token}`);\n  fetch(url + "?key=" + key);\n  fetch(pick("https://user:secret@api.example.com/?key=abc"));\n}\ndeclare function pick(s: string): string;' }, gives: ["fetch GET https://api.example.com/v1/orders @ a#load :2", "fetch GET https://api.example.com/v1/items @ a#load :3", "fetch GET {url + \"\" + key} @ a#load :4", "fetch GET {pick(\"https://api.example.com/\")} @ a#load :5"] },
  { form: "an expression over 200 characters, and control characters", files: { "a.ts": `export function load(options: Record<string, string>) {\n  fetch(options["${"x".repeat(250)}"]);\n  fetch("/api/\\u202eorders\\u0007");\n}` }, gives: [`fetch GET {options["${"x".repeat(190)}…} @ a#load :2`, "fetch GET /api/orders @ a#load :3"] },
  // Wrappers, one stage
  { form: "a class around ky whose get and post hand on to request(method, url): two stages count as one", files: { "http.ts": 'import ky from "ky";\nclass Http {\n  private client = ky.create({ prefix: "/api/" });\n  async request(method: string, url: string, data: object = {}) {\n    const response = await this.client(url, { method, json: data });\n    return response.json();\n  }\n  async get(url: string) {\n    return (await this.request("get", url));\n  }\n  async post(url: string, data: object) {\n    return (await this.request("post", url, data));\n  }\n}\nexport const http = new Http();', "songs.ts": 'import { http } from "./http";\nexport const songs = {\n  all() { return http.get("songs"); },\n  like(id: string) { return http.post(`songs/${id}/like`, {}); },\n  raw(m: string) { return http.request(m, "songs/raw"); },\n};' }, gives: ["ky {method} {url} @ http#Http.request :5", "ky GET songs (open) @ songs#songs.all(static) :3", "ky POST songs/${id}/like (open) @ songs#songs.like(static) :4", "ky {m} songs/raw (open) @ songs#songs.raw(static) :5"] },
  { form: "functions in a namespace that take the client and the address: HTTP.getVersioned(this.http, url)", files: { "http.ts": 'import { HttpClient, HttpRequest } from "@angular/common/http";\nexport module HTTP {\n  export function getVersioned(http: HttpClient, url: string, version?: string) {\n    const headers = createHeaders(version);\n    return handle(http.get(url, { headers }));\n  }\n  export function upload(http: HttpClient, method: string, url: string, file: Blob) {\n    const req = new HttpRequest(method, url, file);\n    return http.request(req);\n  }\n  function createHeaders(version?: string) { return { version: version ?? "" }; }\n  function handle<T>(x: T) { return x; }\n}', "apps.ts": 'import { HttpClient } from "@angular/common/http";\nimport { HTTP } from "./http";\nimport { ApiUrl } from "./url";\nexport class Apps {\n  constructor(private readonly http: HttpClient, private readonly apiUrl: ApiUrl) {}\n  getApp(name: string) {\n    const url = this.apiUrl.buildUrl(`api/apps/${name}`);\n    return HTTP.getVersioned(this.http, url);\n  }\n  upload(file: Blob) {\n    return HTTP.upload(this.http, "POST", "/api/apps/image", file);\n  }\n}', "url.ts": 'export class ApiUrl {\n  constructor(private readonly base: string) {}\n  buildUrl(path: string) { return this.base + path; }\n}' }, gives: ["httpClient GET api/apps/${name} (open) @ apps#Apps.getApp :8", "httpClient POST /api/apps/image (open) @ apps#Apps.upload :11", "httpClient GET {url} @ http#HTTP.getVersioned(static) :5", "httpClient {method} {url} @ http#HTTP.upload(static) :9"] },
  { form: "an address builder of our own in the caller, and a wrapper the caller imports", files: { "api.ts": 'export function buildUrl(path: string) { return "/base/" + path; }\nexport const getJson = (url: string) => fetch(buildUrl(url)).then(r => r.json());', "a.ts": 'import { getJson } from "./api";\nexport const load = (id: number) => getJson(`orders/${id}`);' }, gives: ["fetch GET orders/${id} (open) @ a#load :2", "fetch GET {buildUrl(url)} @ api#getJson :2"] },
  { form: "a function that sends two requests is no wrapper", files: { "a.ts": 'export function both(url: string) {\n  fetch(url);\n  return fetch(url, { method: "POST" });\n}\nexport const call = () => both("/api/x");' }, gives: ["fetch GET {url} @ a#both :2", "fetch POST {url} @ a#both :3"] },
  { form: "a function that hands on to a wrapper of two stages, called before it is declared: no third stage, whatever is read first", files: { "a.ts": 'import { http } from "./http";\nexport const x = () => loadUrl("/x");\nexport function loadUrl(u: string) {\n  return http.get(u);\n}', "http.ts": 'import ky from "ky";\nclass Http {\n  private client = ky.create({ prefix: "/api/" });\n  async request(method: string, url: string) {\n    return this.client(url, { method });\n  }\n  async get(url: string) {\n    return this.request("get", url);\n  }\n}\nexport const http = new Http();', "store.ts": 'import { http } from "./http";\nexport const load = () => http.get("songs");' }, gives: ["ky GET {u} @ a#loadUrl :4", "ky {method} {url} @ http#Http.request :5", "ky GET songs (open) @ store#load :2"] },
  { form: "a function that changes the address is no wrapper", files: { "a.ts": 'export function load(url: string) { return fetch("/api/" + url); }\nexport function trimmed(url: string) {\n  url = url.trim();\n  return fetch(url);\n}\nexport const call = () => [load("x"), trimmed("/api/y")];' }, gives: ["fetch GET /api/${url} @ a#load :1", "fetch GET {url} @ a#trimmed :4"] },
];

/**
 * Vue single-file components in every form that decides what a file gives: a package of its own, written into a temporary
 * folder. Its IDs are kept in test/expected/vue-ids.txt.
 */
export const VUE: Record<string, string> = {
  "package.json": '{"name":"vue-cases","dependencies":{"vue":"^3.5.0"}}',
  "src/Setup.vue": `<script setup lang="ts">
import { ref } from "vue";
import Row from "./OrderList.vue";
export interface Props { title: string }
class Counter { up() {} }
const props = defineProps<Props>();
const total = ref(0);
function save() { total.value++; }
const reset = () => { total.value = 0; };
console.log(props.title);
</script>

<template>
  <h1 v-if="total > 0 && props.title">{{ total ? "some" : "none" }}</h1>
  <Row v-for="i in 3" :key="i" @click="save" />
</template>

<style scoped>
h1 { color: red; }
</style>
`,
  "src/Both.vue": `<script lang="ts">
export const shared = 1;
export default { name: "Both", inheritAttrs: false };
</script>
<script setup lang="ts">
function own() {}
</script>
<template><b @click="own">{{ shared }}</b></template>
`,
  "src/Options.vue": `<template>
  <div :class="{ busy }" @click="save()">{{ total }}</div>
</template>

<script>
import Row from "./OrderList.vue";
export default {
  name: "Options",
  components: { Row },
  props: { id: Number },
  data() { return { busy: false, orders: [] }; },
  computed: {
    total() { return this.orders.length; },
    full: { get() { return this.busy; }, set(v) { this.busy = v; } },
    plain: Row,
  },
  watch: { busy(now) { if (now) this.load(); } },
  methods: {
    save() { this.busy = true; this.load(); },
    load: async function () {},
    total() {},
  },
  mounted() { this.save(); },
};
</script>
`,
  "src/Define.vue": `<script lang="ts">
import { defineComponent } from "vue";
export default defineComponent({
  setup() { return { go: () => 1 }; },
  methods: { go() {} },
});
</script>
<template><i @click="go">x</i></template>
`,
  "src/NoScript.vue": "<template>\n  <p>only a template and a style</p>\n</template>\n<style>p { margin: 0; }</style>\n",
  "src/OnlyTemplate.vue": "<template><p>x</p></template>\n",
  "src/OrderList.vue": "<script setup>\nconst rows = [];\n</script>\n<template><ul><li v-for=\"r in rows\">{{ r }}</li></ul></template>\n",
  "src/OrderList.ts": "export const rows: number[] = [];\n",
  "src/External.vue": "<script src=\"./external.ts\"></script>\n<template><p>{{ value }}</p></template>\n",
  "src/external.ts": "export default { data() { return { value: 1 }; } };\n",
  "src/Tsx.vue": "<script setup lang=\"tsx\">\nconst Item = () => <li>x</li>;\n</script>\n<template><Item /></template>\n",
  "src/Broken.vue": "<script setup lang=\"ts\">\nconst ok = 1;\nfunction broken( {\n</script>\n<template><p>{{ ok }}</p></template>\n",
  "src/Pug.vue": "<script setup>\nconst shown = 1;\n</script>\n<template lang=\"pug\">\np {{ shown }}\n</template>\n",
  "src/Elsewhere.vue": "<script setup>\nconst shown = 1;\n</script>\n<template src=\"./elsewhere.html\"></template>\n",
  "src/elsewhere.html": "<p>{{ shown }}</p>\n",
  "src/Klass.vue": `<script lang="ts">
import { Component, Vue } from "vue-property-decorator";
@Component
export default class Klass extends Vue {
  count = 0;
  add() { this.count++; }
}
</script>
<template><b @click="add">{{ count }}</b></template>
`,
};

const SETUP = (script: string, template: string) => `<script setup lang="ts">\n${script}\n</script>\n<template>\n${template}\n</template>\n`;

/**
 * What a Vue template and the scripts of a Vue file name, each form with the relations it must give and those it must not.
 * `~template` of the module is where the template's start; a component it uses is a relation between the modules.
 */
export const VUE_RELATIONS: { form: string; files: Record<string, string>; gives: string[]; not?: string[] }[] = [
  { form: "a component used only in the template", files: { "Card.vue": SETUP("const a = 1;", "<b>{{ a }}</b>"), "List.vue": SETUP("import Card from './Card.vue';", "<Card />") }, gives: ["call List.vue -> Card.vue"] },
  { form: "the same in kebab case", files: { "UserCard.vue": SETUP("const a = 1;", "<b>{{ a }}</b>"), "List.vue": SETUP("import UserCard from './UserCard.vue';", "<user-card></user-card>") }, gives: ["call List.vue -> UserCard.vue"], not: ["call List.vue -> UserCard.vue 2"] },
  { form: '@click="save" and @click="save()"', files: { "A.vue": SETUP("function save() {}\nfunction load() {}", '<b @click="save">x</b><i @click="load()">y</i>') }, gives: ["use A.vue#~template -> A.vue#save", "call A.vue#~template -> A.vue#load"], not: ["call A.vue#~template -> A.vue#save", "use A.vue#~template -> A.vue#load"] },
  { form: "{{ total }}, once however often the tools repeat it", files: { "A.vue": SETUP("const total = 1;", "<b>{{ total }}</b>") }, gives: ["use A.vue#~template -> A.vue#total"], not: ["use A.vue#~template -> A.vue#total 2"] },
  { form: "v-for with its local variable", files: { "A.vue": SETUP("const rows = [1];\nconst r = 2;", '<b v-for="r in rows">{{ r }}</b>') }, gives: ["use A.vue#~template -> A.vue#rows"], not: ["use A.vue#~template -> A.vue#r"] },
  { form: "a name in an object of the template, written short", files: { "A.vue": SETUP("const active = true;\nconst m = 1;", '<div :class="{ active, available: m }">x</div>') }, gives: ["use A.vue#~template -> A.vue#active", "use A.vue#~template -> A.vue#m"] },
  { form: "v-model", files: { "A.vue": SETUP("let text = '';", '<input v-model="text" />') }, gives: ["use A.vue#~template -> A.vue#text"] },
  // An object is a type of the model: the template, a member of the module, uses it as the module does.
  { form: "a directive of its own: v-focus", files: { "focus.ts": "export const vFocus = { mounted() {} };", "A.vue": SETUP("import { vFocus } from './focus';\nconst vLocal = (el: HTMLElement) => el.focus();", "<input v-focus v-local />") }, gives: ["use A.vue -> focus#vFocus", "use A.vue#~template -> A.vue#vLocal"] },
  { form: "<component :is>", files: { "A.vue": SETUP("const view = 'b';", '<component :is="view" />') }, gives: ["use A.vue#~template -> A.vue#view"] },
  { form: "a slot with properties", files: { "Box.vue": SETUP("const items = [1];", '<slot :item="items[0]" />'), "A.vue": SETUP("import Box from './Box.vue';\nconst item = 2;\nfunction show(x: unknown) { return x; }", '<Box v-slot="{ item }">{{ show(item) }}</Box>') }, gives: ["call A.vue -> Box.vue", "call A.vue#~template -> A.vue#show"], not: ["use A.vue#~template -> A.vue#item"] },
  { form: "defineProps and defineEmits lead out, the props are used", files: { "A.vue": SETUP("const props = defineProps<{ n: number }>();\nconst emit = defineEmits<{ done: [] }>();\nfunction go() { emit('done'); return props.n; }", '<b @click="go">{{ props.n }}</b>') }, gives: ["call A.vue#go -> A.vue#emit", "use A.vue#go -> A.vue#props", "use A.vue#~template -> A.vue#props", "use A.vue#~template -> A.vue#go"] },
  // A call of the module to one of its own members is no relation, as in any module: here the call leads to another file.
  { form: "options: code in watch belongs to the module", files: { "api.ts": "export function send() {}", "A.vue": "<template><b>x</b></template>\n<script>\nimport { send } from './api';\nexport default {\n  computed: { total() { return 1; } },\n  watch: { total() { send(); } },\n};\n</script>\n" }, gives: ["call A.vue -> api"], not: ["call A.vue#total -> api#send"] },
  { form: "options: this.save() in a method, a lifecycle hook and watch; the template finds the members", files: { "A.vue": "<template><b @click=\"save()\">{{ total }}</b></template>\n<script>\nexport default {\n  computed: { total() { return 1; } },\n  watch: { total() { this.load(); } },\n  methods: { save() { this.load(); }, load() {} },\n  mounted() { this.save(); },\n};\n</script>\n" }, gives: ["call A.vue#save -> A.vue#load", "call A.vue#mounted -> A.vue#save", "call A.vue#~template -> A.vue#save", "use A.vue#~template -> A.vue#total"], not: ["call A.vue#total -> A.vue#load"] },
  { form: "options with components: an element finds the component they name", files: { "UserCard.vue": SETUP("const a = 1;", "<b>{{ a }}</b>"), "A.vue": "<template><user-card /></template>\n<script>\nimport UserCard from './UserCard.vue';\nexport default { components: { UserCard } };\n</script>\n" }, gives: ["call A.vue -> UserCard.vue"] },
  { form: "a component registered globally has no relation", files: { "main.ts": "import { createApp } from 'vue';\nimport Card from './Card.vue';\ncreateApp({}).component('GlobalCard', Card);", "Card.vue": SETUP("const a = 1;", "<b>{{ a }}</b>"), "A.vue": SETUP("const b = 1;", "<GlobalCard />") }, gives: ["use main -> Card.vue"], not: ["call A.vue -> Card.vue"] },
  { form: "a .ts file imports the default of a .vue: the module", files: { "Card.vue": SETUP("function inner() {}", "<b @click=\"inner\">x</b>"), "b.ts": "import Card from './Card.vue';\nexport function f() { return Card; }" }, gives: ["use b -> Card.vue"], not: ["use b#f -> Card.vue#inner"] },
  { form: "a .ts file cannot import what <script setup> declares", files: { "Card.vue": SETUP("function inner() {}", "<b>x</b>"), "b.ts": "import { inner } from './Card.vue';\nexport function f() { return inner(); }" }, gives: [], not: ["call b#f -> Card.vue#inner"] },
];
