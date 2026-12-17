import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, test } from "vitest";
import { templateParser } from "../src/compiler/angular.ts";
import { CompanionReader } from "../src/compiler/companions.ts";
import { Disk } from "../src/compiler/disk.ts";
import type { FileFacts, MemberFact, TypeFact } from "../src/compiler/facts.ts";
import { readFile } from "../src/compiler/read.ts";
import { TempFolder } from "./temp.ts";

const folder = new TempFolder();
afterAll(() => folder.remove());

const CORE = `import { Component, Directive, Pipe, Input, Output, input, output, model } from "@angular/core";\n`;
const types = (text: string) => readFile("a.ts", text, "").declarations.filter((d): d is TypeFact => d.what === "type");
const angular = (text: string) => types(text).map(t => [t.name, t.angular]);

test("a component, a directive and a pipe are known by their decorators from @angular/core", () => {
  expect(angular(`${CORE}
@Component({ selector: "app-cart", template: "<b></b>" }) export class Cart {}
@Directive({ selector: "[appHighlight]" }) export class Highlight {}
@Pipe({ name: "money", standalone: true }) export class Money {}
export class Plain {}`)).toEqual([
    ["Cart", { what: "component", selector: "app-cart" }],
    ["Highlight", { what: "directive", selector: "[appHighlight]" }],
    ["Money", { what: "pipe", pipe: "money" }],
    ["Plain", undefined],
  ]);
});

test("a decorator counts under another name and through a namespace, as long as it comes from @angular/core", () => {
  expect(angular(`import { Component as C } from "@angular/core";\n@C({ selector: 'a-b', template: '' }) class A {}`)).toEqual([["A", { what: "component", selector: "a-b" }]]);
  expect(angular(`import * as ng from "@angular/core";\n@ng.Directive({ selector: \`[x]\` }) class A {}`)).toEqual([["A", { what: "directive", selector: "[x]" }]]);
  // A function of the project's own is no decorator of Angular, nor is one of another package.
  expect(angular(`import { Directive } from "@angular/core";\nfunction Component(o: object) { return (c: unknown) => c; }\n@Component({ selector: "a-b" }) class A {}`)).toEqual([["A", undefined]]);
  expect(angular(`import { Component } from "@other/core";\n@Component({ selector: "a-b" }) class A {}`)).toEqual([["A", undefined]]);
  expect(angular(`import type { Component } from "@angular/core";\n@Component({ selector: "a-b" }) class A {}`)).toEqual([["A", undefined]]);
});

test("a selector or a name that is no written text stays empty", () => {
  expect(angular(`${CORE}const S = "app-x";\n@Component({ selector: S, template: "" }) class A {}\n@Pipe({ name: \`p\${1}\` }) class P {}\n@Directive({}) class D {}`)).toEqual([
    ["A", { what: "component", selector: "" }],
    ["P", { what: "pipe", pipe: "" }],
    ["D", { what: "directive" }],
  ]);
});

test("aliases of inputs and outputs come from decorators, functions and the lists of the decorator, when they are text", () => {
  const [cart] = types(`${CORE}
@Component({ selector: "app-cart", template: "", inputs: ["size: cartSize", "plain", { name: "mode", alias: "cartMode" }], outputs: ["closed: cartClosed"] })
export class Cart {
  @Input("order") current: unknown;
  @Input({ alias: "customerName", required: true }) customer = "";
  @Input() same: unknown;
  @Input(ALIAS) computed: unknown;
  @Output("saved") onSave = null;
  total = input(0, { alias: "sum" });
  needed = input.required<number>({ alias: "need" });
  changed = output({ alias: "change" });
  value = model(0, { alias: "v" });
  shown = model.required<boolean>({ alias: "isShown" });
  plainInput = input(1);
  other = notAngular({ alias: "nope" });
}`);
  expect(cart!.angular!.aliases).toEqual({
    cartSize: "size", cartMode: "mode", cartClosed: "closed", order: "current", customerName: "customer", saved: "onSave",
    sum: "total", need: "needed", change: "changed", v: "value", isShown: "shown",
  });
});

// ---- templates ----

const ORDERS = fileURLToPath(new URL("./fixtures/angular/orders", import.meta.url));
const parser = await templateParser();

/** The facts of a file of the project, with its templates read, as the compiler process reads them. */
function readOf(path: string, root = ORDERS) {
  return readFile(path, readFileSync(join(root, path), "utf8"), "", new CompanionReader(parser, new Disk(root), root));
}

function templateOf(facts: FileFacts, type: string): MemberFact | undefined {
  const found = facts.declarations.find((d): d is TypeFact => d.what === "type" && d.name === type);
  return found?.members.find(m => m.name === "~template");
}

test("a template in backquotes is a member ~template with the lines of its text in the source file", () => {
  const facts = readOf("src/app/order-row.component.ts");
  // From the line of the opening backquote to the one of the closing; the blank line in between holds nothing.
  expect(templateOf(facts, "OrderRowComponent")).toEqual({
    what: "member", key: "OrderRowComponent.~template", name: "~template", kind: "method", nativeKind: "template", access: "private",
    exported: false, static: false, abstract: false, start: 6, end: 10, loc: 2, complexity: 2,
  });
  expect(facts.syntaxErrors).toBe(0);
  expect(facts.declarations.find(d => d.name === "OrderRowComponent")).not.toHaveProperty("also");
});

test("two components in one file have a template each; a line break written as \\n keeps the template on its line", () => {
  const facts = readOf("src/app/badges.ts");
  expect(templateOf(facts, "OnBadgeComponent")).toMatchObject({ key: "OnBadgeComponent.~template", start: 4, end: 4, loc: 1, complexity: 3 });
  expect(templateOf(facts, "BadgesComponent")).toMatchObject({ key: "BadgesComponent.~template", start: 9, end: 9, loc: 1, complexity: 1 });
});

test("a templateUrl gives a second file of the type, and ~template counts its lines there", () => {
  const facts = readOf("src/app/order-list.component.ts");
  const type = facts.declarations.find(d => d.name === "OrderListComponent") as TypeFact;
  const html = readFileSync(join(ORDERS, "src/app/order-list.component.html"));
  expect(type.also).toEqual([{ path: "src/app/order-list.component.html", hash: createHash("sha256").update(html).digest("hex"), start: 1, end: 10, loc: 9 }]);
  expect(templateOf(facts, "OrderListComponent")).toMatchObject({ in: "src/app/order-list.component.html", start: 1, end: 10, loc: 9, complexity: 3 });
});

test("a template the parser finds errors in counts like a source file with syntax errors", () => {
  const root = folder.project({ "a.ts": `${CORE}@Component({ selector: "a-b", template: "<div><span></div> @if (x {" }) export class A {}` }, "broken");
  const facts = readOf("a.ts", root);
  expect(templateOf(facts, "A")).toBeDefined();
  expect(facts.syntaxErrors).toBeGreaterThan(0);
});

test("without a reader of templates, as when only owners are asked, there is no ~template", () => {
  expect(templateOf(readFile("a.ts", readFileSync(join(ORDERS, "src/app/badges.ts"), "utf8"), ""), "BadgesComponent")).toBeUndefined();
});
