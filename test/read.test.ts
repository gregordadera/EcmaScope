import { expect, test } from "vitest";
import type { MemberFact, TypeFact } from "../src/compiler/facts.ts";
import { readFile } from "../src/compiler/read.ts";

const read = (text: string, path = "a.ts") => readFile(path, text, "");
const names = (text: string, path?: string) => read(text, path).declarations.map(d => d.name);
const member = (text: string, path?: string) => read(text, path).declarations[0] as MemberFact;
const type = (text: string, path?: string) => read(text, path).declarations[0] as TypeFact;

test("names are the written ones in one form, whatever quotes a formatter chose", () => {
  const members = type(`class A { 'plain'() {} "dark-blue" = 1; 12 = 1; [ Symbol.iterator /* c */ ]() {} ["x"] = 1; #secret = 1 }`).members;
  expect(members.map(m => m.name)).toEqual(["plain", `["dark-blue"]`, "[12]", "[Symbol.iterator]", "x", "#secret"]);
});

test("declarations without a name get a reserved or agreed one", () => {
  expect(type("interface A { (x: number): string; new (): A; [k: string]: unknown }").members.map(m => m.name)).toEqual(["~call", "~new", "~index"]);
  expect(type("class A { static { run(); } }").members[0]).toMatchObject({ name: "~static", static: true, kind: "constructor" });
  expect(names("export default () => 1")).toEqual(["default"]);
  expect(names("export default class {}")).toEqual(["default"]);
  expect(names("export = { a: 1 }")).toEqual(["~export"]);
});

test("the form of the code decides between function, class and value", () => {
  const kinds = (text: string) => read(text).declarations.map(d => `${d.what} ${d.kind} ${d.nativeKind ?? ""}`.trim());
  expect(kinds("const a = () => 1, b = function () {}, c = (() => 1) as F")).toEqual(Array(3).fill("member method function"));
  expect(kinds("const a = memo(() => 1), b = styled.div`x`, c = styled(B)`x`, d = React.forwardRef(f)")).toEqual(Array(4).fill("member method function"));
  expect(kinds("const a = class { go() {} }")).toEqual(["type class"]);
  expect(kinds("const a = load(); let b = 1; var c; using d = open();")).toEqual([
    "member field constant", "member field variable", "member field variable", "member field constant",
  ]);
});

test("a call that gives back a function makes one, as far as the code shows it", () => {
  const kinds = (text: string) => read(text).declarations.map(d => d.kind);
  expect(kinds("const a = withAuth(async () => 1), b = withLog(withAuth(() => 1)), c = withRouter(Menu), d = connect(state)(Menu), e = debounce(() => 1, 5), f = _.throttle(function () {}), g = throttleRAF(() => 1)")).toEqual(Array(7).fill("method"));
  expect(kinds("const a = Object.assign(() => 1, { b }), c = Object.assign(memo(Menu), { b }), useCart = create<State>()(persist(set => ({ a: 1 }))), d = Menu.withProps({ a: 1 })")).toEqual(Array(4).fill("method"));
  expect(kinds("const a = withDefaults(options), b = withoutSlash(Url), c = list.map(x => x), d = Object.assign({}, { b }), e = cache(MAX_SIZE), useSsl = isOn(), f = css({ a: 1 }), user = create(() => 1), g = connect(), h = memo()")).toEqual(Array(10).fill("field"));
  expect(type("class A { onKey = withBatch((e) => e ? 1 : 2); size = withUnit(3); }").members.map(m => [m.name, m.kind, m.complexity])).toEqual([["onKey", "method", 2], ["size", "field", undefined]]);
  expect(member("export const PATCH = withAuth(async (r) => { if (r) return 1; });")).toMatchObject({ signature: "export const PATCH", complexity: 2 });
});

test("what a file of server actions exports are functions", () => {
  const code = "export const save = client.schema(S).action(run); const own = client.make(); const later = client.make(); export { later }; export const limit = 1;";
  const kinds = (text: string) => read(text).declarations.map(d => d.kind);
  expect(kinds(`"use strict"; "use server"; ${code}`)).toEqual(["method", "field", "method", "field"]);
  expect(kinds(code)).toEqual(Array(4).fill("field"));
  expect(kinds(`run(); "use server"; ${code}`)).toEqual(["field", "field", "field", "field", "method"]);
});

test("characters that mislead a reader are spelled out in names and left out of signatures", () => {
  const { members } = type(`class A { "a\u202eb" = 1; ["c\u001b[2J"] = 1; [x("\u2066")] = 1 }`);
  expect(members.map(m => m.name)).toEqual([`["a\\u202eb"]`, `["c\\u001b[2J"]`, `[x("\\u2066")]`]);
  expect(members[0]!.signature).toBe(`"ab"`);
  expect(names(`declare module "m\u202e" {}`)).toEqual([`["m\\u202e"]`]);
});

test("a name as long as a text is cut, and stays different from others", () => {
  const { members } = type(`class A { "${"x".repeat(5000)}1" = 1; "${"x".repeat(5000)}2" = 1; "${"x".repeat(200)}" = 1 }`);
  expect(members.map(m => m.name.length)).toEqual([209, 209, 200]);
  expect(members[0]!.name).not.toBe(members[1]!.name);
  expect(members[0]!.key).toBe(`A.${members[0]!.name}`);
});

test("a taken-apart value gives a name each, and its code runs with the module", () => {
  expect(names("export const { left, inner: { right: r }, ...rest } = load(), [, second] = list();")).toEqual(["left", "r", "rest", "second", "~top"]);
});

test("what is exported elsewhere in the file counts as exported", () => {
  const exported = (text: string, path?: string) => read(text, path).declarations.filter(d => d.exported).map(d => d.name);
  expect(exported("const a = 1; function b() {} class C {} const d = 1; export { a, b as x }; export default C;")).toEqual(["a", "b", "C"]);
  expect(exported("function a() {} function b() {} function c() {} module.exports = { a, x: b };", "a.js")).toEqual(["a", "b", "~export"]);
});

test("CommonJS exports are declarations in JavaScript only", () => {
  expect(names("exports.a = exports.b = function () {}; module.exports.c = 1; function D() {} exports.D = D;", "a.cjs")).toEqual(["a", "b", "c", "D"]);
  expect(names("exports = module.exports = class { go() {} };", "a.js")).toEqual(["~export"]);
  expect(names("exports.a = 1;", "a.ts")).toEqual(["~top"]);
});

test("namespaces nest, and what they hold is static", () => {
  const a = type("export namespace A.B { export const x = 1; const y = 2; export interface I {} }");
  expect([a.name, a.types[0]!.name, a.types[0]!.types[0]!.name]).toEqual(["A", "B", "I"]);
  expect(a.types[0]!.members.map(m => [m.name, m.static, m.exported])).toEqual([["x", true, true], ["y", true, false]]);
  expect(type("declare namespace N { const z: number }").members[0]!.exported).toBe(true);
  expect(names(`declare global { interface Window {} } declare module "some-lib" { interface T {} }`)).toEqual(["[global]", `["some-lib"]`]);
});

test("a constant object with code holds it like a namespace: its code entries are static members, its data none", () => {
  const a = type("export const svc = {\n  load(a) { if (a) return 1; },\n  save: async (u) => u ?? 1,\n  other: function () {},\n  get size() { return 1; },\n  set size(v) {},\n  base: '/api',\n  helper,\n  ...rest,\n  deep: { put() {} },\n} as const;");
  expect([a.what, a.kind, a.nativeKind, a.exported, a.start, a.end]).toEqual(["type", "class", "object", true, 1, 11]);
  expect(a.members.map(m => [m.name, m.kind, m.static, m.complexity, m.start])).toEqual([
    ["load", "method", true, 2, 2], ["save", "method", true, 2, 3], ["other", "method", true, 1, 4], ["size", "property", true, 1, 5], ["size", "property", true, 1, 6],
  ]);
  expect(a.members.map(m => m.signature)).toEqual(["load(a)", "save: async (u)", "other: function ()", "get size()", "set size(v)"]);
  const kinds = (text: string, path?: string) => read(text, path).declarations.map(d => `${d.name} ${d.what} ${d.nativeKind ?? ""}`.trim());
  expect(kinds("const a = Object.freeze({ go() {} }), b = ({ go: () => 1 }) satisfies X, c = <X>{ go() {} };")).toEqual(["a type object", "b type object", "c type object"]);
  expect(kinds("const a = { x: 1, f }; let b = { go() {} }; var c = { go() {} }; const d = () => ({ go() {} }); const e = make({ go() {} });")).toEqual([
    "a member constant", "b member variable", "c member variable", "d member function", "e member constant",
  ]);
  // `using` is constant, but what it holds is there to be disposed of.
  expect(kinds("using a = { [Symbol.dispose]() {} }; await using b = { async [Symbol.asyncDispose]() {} }; export {};")).toEqual([
    "a member constant", "b member constant",
  ]);
  expect(kinds("export default { fetch() {} };")).toEqual(["default type object"]);
  // A loader names a module, as an import does: no code of its own. With a parameter or a body it is code again.
  expect(kinds("export const routes = { home: () => import('./home'), about: async () => (import('./about')).then(m => m.About).then(a => a) };")).toEqual(["routes member constant"]);
  expect(type("export const app = { home: () => import('./home'), go() {}, load: (id: string) => import(id), page: () => { return import('./page'); } };").members.map(m => m.name)).toEqual(["go", "load", "page"]);
  expect(kinds("export default { a: 1 };")).toEqual(["default member constant"]);
  expect(type("namespace N { export const inner = { go() {} }; }").members.map(m => `${m.name} ${m.kind}`)).toEqual(["inner field"]);
});

test("module.exports = { … } and export = { … } with code give the module their code entries, as exports.x does", () => {
  const all = (text: string, path = "a.js") => read(text, path).declarations.map(d => `${d.name} ${d.kind}${d.what === "member" && d.static ? " static" : ""}`);
  expect(all("module.exports = { load() {}, save: function () {}, get size() { return 1; }, helper, limit: 3 };\nfunction helper() {}")).toEqual([
    "load method", "save method", "size property", "helper method",
  ]);
  expect(all("module.exports = { helper, limit: 3 };\nfunction helper() {}")).toEqual(["~export field", "helper method"]);
  expect(all("module.exports = { load() {} };", "a.ts")).toEqual(["~top method"]);
  expect(all("export = { load() {}, get size() { return 1; }, helper, limit: 3 };\nfunction helper() {}", "a.ts")).toEqual([
    "load method", "size property", "helper method",
  ]);
  expect(all("export = { helper, limit: 3 };\nfunction helper() {}", "a.ts")).toEqual(["~export field", "helper method"]);
});

test("access is as written", () => {
  const { members } = type("class A { a = 1; protected b = 1; private c() {} #d = 1; constructor(protected readonly e: string, f: string) {} }");
  expect(members.map(m => `${m.name} ${m.access}`)).toEqual(["a public", "b protected", "c private", "#d private", "constructor public", "e protected"]);
});

test("a file that only passes on is a barrel; one with an effect is not", () => {
  expect(read(`export * from "./a"; import { b } from "./b"; export { b };`).barrel).toBe(true);
  expect(read(`import "./polyfill"; export * from "./a";`).barrel).toBe(false);
  expect(read(`import "./styles.css"; export * from "./a";`).barrel).toBe(true);
  expect(read("").barrel).toBe(false);
});

test("a directive is no code", () => {
  expect(names(`"use client";\nexport const a = 1;`)).toEqual(["a"]);
});

test("lines of code leave out blank lines and comments, not lines of a text", () => {
  expect(member("export function f() {\n  // c\n\n  /* d\n   e */\n  return 1; // f\n}").loc).toBe(3);
  expect(member("const t = `a\n\n  // not a comment\nb`;").loc).toBe(3);
  expect(member("function F() {\n  return (\n    <p>\n      text\n\n      {/* c */}\n    </p>\n  );\n}", "a.tsx").loc).toBe(8);
  expect(member("const a =\n  b\n  && c\n  ;").loc).toBe(3);
});

test("complexity counts decisions and is absent without code", () => {
  expect(member("function f(a) { if (a && b || c) return a ? 1 : 2; for (;;) {} switch (a) { case 1: case 2: default: } a ??= 1; }").complexity).toBe(9);
  expect(type("class A { constructor(a = b ?? c) {} go(a = b || c) {} }").members.map(m => m.complexity)).toEqual([2, 2]);
  expect(member("declare function f(): void;").complexity).toBeUndefined();
  expect(member("const a = 1;").complexity).toBeUndefined();
});

test("a signature shows neither values, bodies nor comments", () => {
  const signature = (text: string) => member(text).signature;
  expect(signature(`export const password = "not for the model";`)).toBe("export const password");
  expect(signature("let a: string | undefined = (b);")).toBe("let a: string | undefined");
  expect(signature("const f = async (a: number, // first\n  b = 2): Promise<void> => { go(); }")).toBe("const f = async (a: number, b = 2): Promise<void>");
  expect(signature("function f(a: string): void {}")).toBe("function f(a: string): void");
  expect(signature("export const { a } = load();")).toBe("export const a");
  expect(type("class A { @Input({ a: 1 }) public b?: string }").members[0]!.signature).toBe("public b?: string");
  expect(signature(`function f(${"a".repeat(300)}) {}`)).toHaveLength(160);
});

test("broken code is counted and read as far as it goes", () => {
  const facts = read("export function a() {}\nexport class { \nconst b = ;");
  expect(facts.syntaxErrors).toBeGreaterThan(0);
  expect(facts.declarations[0]!.name).toBe("a");
});

test("what has no name in broken code, or in another language such as Flow, is not in the model", () => {
  const all = (text: string) => read(text, "a.js").declarations.flatMap(d => [d.name, ...d.what === "type" ? d.members.map(m => m.name) : []]);
  expect(all("enum { A }\nconst { a: } = b;\nclass { }\ninterface { a: 1 }\nfunction () {}\nconst ok = 1;").filter(n => n !== "~top")).toEqual(["ok"]);
  expect(all("declare class List {\n  @@iterator(): Iterator<Sheet>;\n  length: number;\n}")).toEqual(["List", "length"]);
  expect((read("namespace N { enum { A } class B {} }").declarations[0] as TypeFact).types.map(t => t.name)).toEqual(["B"]);
  expect(all("class A { constructor(private { a }, private b) {} }")).toEqual(["A", "constructor", "b"]);
});

test("what is never closed ends with the last text of the file", () => {
  const facts = read("const a = <b>\n  text\n\n\n", "a.tsx");
  expect([facts.lines, facts.declarations[0]!.end]).toEqual([2, 2]);
});

test("a long name is cut wherever it stands", () => {
  const long = "a".repeat(300);
  for (const text of [`interface ${long} {}`, `type ${long} = 1`, `enum ${long} {}`, `namespace ${long} { const a = 1 }`, `class ${long} {}`, `const ${long} = 1`, `const { ${long} } = b`]) {
    expect(read(text).declarations[0]!.name).toMatch(/^a{200}…[0-9a-f]{8}$/);
  }
});

test("lines count from 1 and end with the last text", () => {
  expect(read("const a = 1;\r\n\r\nconst b = {\r\n};\r\n\r\n")).toMatchObject({ lines: 4, declarations: [{ start: 1, end: 1 }, { start: 3, end: 4, loc: 2 }] });
  expect(read("").lines).toBe(1);
  // Editors show these two inside the line; the compiler ends a line at them.
  expect(read("const a = '\u2028\u2029';\nconst b = 1;").declarations[1]).toMatchObject({ start: 2, end: 2 });
});
