import { afterEach, beforeEach, expect, test } from "vitest";
import { exportModel } from "../src/export.ts";
import type { Model, ModelMember, ModelType } from "../src/model/model.ts";
import { NOTE_SYNTAX } from "../src/notes.ts";
import { CASES } from "./cases.ts";
import { TempFolder } from "./temp.ts";

let temp: TempFolder;
beforeEach(() => { temp = new TempFolder(); });
afterEach(() => temp.remove());

let projects = 0;
async function read(files: Record<string, string>, manifest: object = { name: "p" }): Promise<Model> {
  return exportModel(temp.project({ "package.json": JSON.stringify(manifest), ...files }, `project ${++projects}`));
}
const find = (model: Model, id: string): ModelType | ModelMember => [...model.types, ...model.members].find(x => x.id === id)!;
/** Notes as `kind line text (form via)`. */
const notes = (x: ModelType | ModelMember | undefined) => (x?.notes ?? []).map(n => `${n.kind} ${n.line}${n.text ? ` ${n.text}` : ""} (${n.form}${n.via ? ` ${n.via}` : ""})`);

test("@ai notes and keys stand in the comment above a declaration, also in its JSDoc and between its decorators", async () => {
  const model = await read({
    "a.ts": [
      '// @ai keep="Loaded by the plugin host"',
      "export function activate() {}",
      "/**",
      " * Parses the order file.",
      ' * @ai caution="Format is shared with the backend" role="parser" stability="stable"',
      " */",
      "export class OrderParser {",
      '  /** @ai keep="" sideEffects="none" */',
      "  parse() {}",
      "}",
      "declare function mark(t: unknown): void;",
      "@mark",
      '// @ai keep="Found by the container"',
      "export class Service {}",
      '// @ai keep="Both of them"',
      "export const a = 1, b = 2;",
      "// @ai importance=\"high\" nonsense=\"x\" keep=\"after other keys\"",
      "export let c = 3;",
    ].join("\n"),
  });
  expect(notes(find(model, "m:p|a#activate"))).toEqual(["keep 1 Loaded by the plugin host (comment)"]);
  const parser = find(model, "t:p|a#OrderParser") as ModelType;
  expect(notes(parser)).toEqual(["caution 5 Format is shared with the backend (comment)"]);
  expect(parser.aiTags).toEqual({ role: "parser", stability: "stable" });
  expect(parser.role).toEqual({ value: "parser", source: "explicit" });
  expect(parser.summary).toBe("Parses the order file.");
  const parse = find(model, "m:p|a#OrderParser.parse");
  expect([notes(parse), parse.aiTags]).toEqual([["keep 8 (comment)"], { sideEffects: "none" }]);
  expect(notes(find(model, "t:p|a#Service"))).toEqual(["keep 13 Found by the container (comment)"]);
  expect([notes(find(model, "m:p|a#a")), notes(find(model, "m:p|a#b"))]).toEqual([["keep 15 Both of them (comment)"], ["keep 15 Both of them (comment)"]]);
  const c = find(model, "m:p|a#c");
  expect([notes(c), c.aiTags]).toEqual([["keep 17 after other keys (comment)"], { priority: "high" }]);
  expect(model.analyses.roles.rules).toContainEqual({ value: "parser", source: "explicit", rule: 'Written in the code: @ai role="parser". It comes before any rule.' });
});

test("what only looks like a note is none", async () => {
  const model = await read({
    "a.ts": [
      '// @ai keep="A blank line follows"',
      "",
      "export function far() {}",
      'export const text = `',
      '// @ai keep="A line of a string"',
      "`;",
      "export function inside() {",
      '  // @ai keep="In the body, above nothing that is declared"',
      "  return 1;",
      "}",
      '// @AI KEEP="Capitals" ',
      '// We keep="x" in prose',
      'export const d = 1; // @ai keep="Behind code"',
      "export const e = 2;",
    ].join("\n"),
  });
  expect([...model.types, ...model.members].filter(x => x.notes || x.aiTags)).toEqual([]);
});

test("the code's own signs: @deprecated, @public, a suppressed rule and task comments", async () => {
  const model = await read({
    "a.ts": [
      "/** @deprecated Use {@link next} instead. */",
      "export function old() {}",
      "/**",
      " * Kept for others.",
      " * @public",
      " */",
      "export function api() {}",
      "// eslint-disable-next-line @typescript-eslint/no-unused-vars -- read by reflection",
      "function hidden() {}",
      "/* eslint-disable-next-line no-console, no-unused-vars */",
      "function quiet() {}",
      "// eslint-disable-next-line no-console",
      "function loud() {}",
      "export class Shop {",
      "  run() {",
      "    // TODO: split this up",
      "    /* FIXME */ return 1; // HACK(anna) for the demo",
      "  }",
      "  // TODO(bert) - name it",
      "}",
      "// TODOS are no task, nor is a todo, nor a NOTE: TODO",
      "/** TODO describe */",
      "export const later = 1;",
    ].join("\n"),
  });
  expect(notes(find(model, "m:p|a#old"))).toEqual(["obsolete 1 Use {@link next} instead. (attribute @deprecated)"]);
  expect(notes(find(model, "m:p|a#api"))).toEqual(["keep 5 (attribute @public)"]);
  expect(notes(find(model, "m:p|a#hidden"))).toEqual(["keep 8 read by reflection (suppression @typescript-eslint/no-unused-vars)"]);
  expect(notes(find(model, "m:p|a#quiet"))).toEqual(["keep 10 (suppression no-unused-vars)"]);
  expect(find(model, "m:p|a#loud").notes).toBeUndefined();
  expect(notes(find(model, "m:p|a#Shop.run"))).toEqual(["task 16 split this up (comment TODO)", "task 17 (comment FIXME)", "task 17 for the demo (comment HACK)"]);
  expect(notes(find(model, "t:p|a#Shop"))).toEqual(["task 19 name it (comment TODO)"]);
  expect(notes(find(model, "m:p|a#later"))).toEqual(["task 22 describe (comment TODO)"]);
  expect(find(model, "t:p|a").notes).toBeUndefined();
});

test("a deprecation text over several lines is read whole; a suppression for the whole file is no note", async () => {
  const model = await read({
    "a.ts": [
      "/* eslint-disable @typescript-eslint/no-unused-vars */",
      "export function first() {}",
      "/**",
      " * Loads it.",
      " * @deprecated Will be removed. Use the",
      " * {@link next} function instead.",
      " * @param x the value",
      " */",
      "export function old(x: number) {}",
      "/**",
      " * @deprecated Gone soon",
      " */",
      "export function older() {}",
    ].join("\n"),
  });
  expect(find(model, "m:p|a#first").notes).toBeUndefined();
  expect(notes(find(model, "m:p|a#old"))).toEqual(["obsolete 5 Will be removed. Use the {@link next} function instead. (attribute @deprecated)"]);
  expect(notes(find(model, "m:p|a#older"))).toEqual(["obsolete 11 Gone soon (attribute @deprecated)"]);
});

test("task comments outside of declarations belong to the module", async () => {
  const model = await read({ "a.ts": "// TODO: one module per file\nimport './b';\nexport const a = 1;\n", "b.ts": "" });
  expect(notes(find(model, "t:p|a"))).toEqual(["task 1 one module per file (comment TODO)"]);
});

test("a summary is the first sentence of the JSDoc comment, as plain text", async () => {
  const model = await read({
    "a.ts": [
      "/** Adds two numbers. Then it rounds them, see {@link round | rounding}. */",
      "export function add() {}",
      "/**",
      " * Rounds a number",
      " * to whole cents, e.g. 1.005.",
      " *",
      " * More text.",
      " * @param x the number",
      " */",
      "export function round(x: number) {}",
      "/** @returns nothing */",
      "export function none() {}",
      "// Not JSDoc.",
      "export function plain() {}",
      "/** Colors. */",
      "export enum Color {",
      "  /** The red one. */",
      "  Red,",
      "}",
    ].join("\n"),
  });
  expect(find(model, "m:p|a#add").summary).toBe("Adds two numbers.");
  expect(find(model, "m:p|a#round").summary).toBe("Rounds a number to whole cents, e.g. 1.005.");
  for (const id of ["m:p|a#none", "m:p|a#plain", "m:p|a#Color.Red"]) expect(find(model, id).summary).toBeUndefined();
  expect(find(model, "t:p|a#Color").summary).toBe("Colors.");
  expect(model.analyses.summaries).toMatchObject({ types: 1, typesTotal: 1, members: 2, membersTotal: 4 });
});

test("what a tool wrote is generated, told by its first comments or its name", async () => {
  const model = await read({
    "head.ts": "// @generated by the schema tool\nexport class Client {}\n",
    "go.ts": "/* Code generated by a tool. DO NOT EDIT. */\n\nexport const a = 1;\n",
    "api.generated.ts": "export const b = 1;\n", "orders.g.ts": "export const c = 1;\n", "__generated__/schema.ts": "export type S = 1;\n",
    "mine.ts": "export const d = 1;\n// Do not edit the line above.\n",
    "both.js": "exports.e = 1;\n", "both.d.ts": "// auto-generated\nexport const e: number;\n",
  });
  const generated = model.types.filter(t => t.generated).map(t => t.id.slice(4)).sort();
  expect(generated).toEqual(["__generated__/schema", "__generated__/schema#S", "api.generated", "go", "head", "head#Client", "orders.g"]);
  const both = find(model, "t:p|both") as ModelType;
  expect([both.generated, both.files.map(f => f.generated ?? false)]).toEqual([false, [false, true]]);
});

test("what a package is, as far as its package.json says", async () => {
  const kinds = async (manifest: object, files: Record<string, string> = { "a.ts": "" }) => {
    const model = await read({ ...files, "test/a.test.ts": "" }, manifest);
    return model.projects.map(p => [p.outputKind, p.publicApi]);
  };
  expect(await kinds({ name: "p", bin: "cli.js" })).toEqual([["exe", { value: "external", source: "explicit" }], ["test", undefined]]);
  expect(await kinds({ name: "p", exports: "./a.js" })).toEqual([["library", { value: "external", source: "explicit" }], ["test", undefined]]);
  expect(await kinds({ name: "p", private: true, scripts: { dev: "next dev" } })).toEqual([["exe", { value: "internal", source: "explicit" }], ["test", undefined]]);
  expect(await kinds({ name: "p" })).toEqual([[undefined, undefined], ["test", undefined]]);
});

test("the model says how notes are written, and the pattern finds what the example writes", async () => {
  const model = await read({ "a.ts": "" });
  expect(model.analyses.notes.syntax).toEqual(NOTE_SYNTAX);
  for (const [kind, { example, pattern }] of Object.entries(model.analyses.notes.syntax)) {
    // As CodeCivitas checks a spelling before it offers it.
    const line = `    ${example.replace("<reason>", "Loaded by name from a plugin list.")}`;
    expect(new RegExp(pattern).exec(line)?.groups?.["reason"], kind).toBe("Loaded by name from a plugin list.");
    expect(new RegExp(pattern).test(` * @ai role="x" ${kind}="y"`)).toBe(true);
    expect(new RegExp(pattern).test(`const s = '// @ai ${kind}="y"'`)).toBe(false);
  }
  expect(model.source.parts).toEqual(["members", "memberEdgesCompact", "notes", "summaries", "httpCalls"]);
});

test("the cases of every ID carry their notes and signs", async () => {
  const model = await exportModel(temp.project(CASES, "cases"));
  const at = (id: string) => find(model, `m:@ids/core|src/notes#${id}`);
  expect([notes(at("kept")), at("kept").aiTags]).toEqual([["keep 1 Kept on purpose (comment)"], { role: "tool" }]);
  expect(notes(at("old"))).toEqual(["obsolete 3 Use kept. (attribute @deprecated)", "task 5 remove (comment TODO)"]);
  expect(at("text").notes).toBeUndefined();
  expect(model.types.filter(t => t.generated).map(t => t.id).sort()).toEqual([
    "t:@ids/core|src/__generated__/schema", "t:@ids/core|src/__generated__/schema#Schema", "t:@ids/core|src/client.generated",
  ]);
});
