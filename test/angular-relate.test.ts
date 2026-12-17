import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, expect, test } from "vitest";
import { templateParser } from "../src/compiler/angular.ts";
import { CompanionReader } from "../src/compiler/companions.ts";
import { Disk } from "../src/compiler/disk.ts";
import { angularPlaces } from "../src/compiler/facts.ts";
import { readFile } from "../src/compiler/read.ts";
import { Relator } from "../src/compiler/relations.ts";
import { TemplateRelations } from "../src/compiler/templates.ts";
import { exportModel } from "../src/export.ts";
import type { Model } from "../src/model/model.ts";
import { ANGULAR } from "./cases.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

const short = (id: string) => id.replace(/^[tm]:p\|/, "");

/** Relations between members and between types as `call a#f -> b#g`, with the count when there is more than one. */
function relations(model: Model): string[] {
  const { kinds, rows } = model.memberEdgesCompact;
  const members = rows.map(([from, to, kind, count]) => `${kinds[kind]} ${short(model.members[from]!.id)} -> ${short(model.members[to]!.id)}${count > 1 ? ` ${count}` : ""}`);
  const types = model.edges.map(e => `${e.kind} ${short(e.from)} -> ${short(e.to)}${e.count > 1 ? ` ${e.count}` : ""}`);
  return [...members, ...types].sort();
}

let projects = 0;
async function read(files: Record<string, string>): Promise<Model> {
  return exportModel(temp.project({ "package.json": JSON.stringify({ name: "p" }), ...files }, `project ${++projects}`));
}

test.each(ANGULAR)("a template: $form", async ({ files, gives, not = [] }) => {
  const all = await read(files).then(relations);
  expect(all).toEqual(expect.arrayContaining(gives));
  const once = all.map(r => r.replace(/ \d+$/, ""));
  for (const wrong of not) expect(/ \d+$/.test(wrong) ? all : once).not.toContain(wrong);
});

// ---- the lines of each place, at the function that collects ----

const ORDERS = fileURLToPath(new URL("./fixtures/angular/orders", import.meta.url));
const parser = await templateParser();

/** The relator of the project's one program, as the compiler process makes it, with what templates can name. */
function ordersRelator(): Relator {
  const paths = readdirSync(join(ORDERS, "src/app")).filter(f => f.endsWith(".ts")).map(f => `src/app/${f}`);
  const disk = new Disk(ORDERS);
  const read = paths.map(p => readFile(p, readFileSync(join(ORDERS, p), "utf8"), "", new CompanionReader(parser, disk, ORDERS)));
  const program = ts.createProgram(paths.map(p => join(ORDERS, p)), { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, moduleResolution: ts.ModuleResolutionKind.Bundler, experimentalDecorators: true, strict: true });
  const templates = new TemplateRelations(parser, angularPlaces(read), () => disk, ORDERS);
  return new Relator(program, file => {
    const path = relative(ORDERS, file.fileName).replaceAll("\\", "/");
    return paths.includes(path) ? path : undefined;
  }, templates);
}
const relator = ordersRelator();

function collected(path: string): string[] {
  const found: string[] = [];
  relator.markup(join(ORDERS, path), path, (_from, to, kind, line) => found.push(`${line} ${kind} ${to.map(t => `${t.path.replace(/^src\/app\//, "")}#${t.key}`).join(" ")}`));
  return found.sort((a, b) => parseInt(a) - parseInt(b) || a.localeCompare(b));
}

test("each place in a template file has its line there", () => {
  expect(collected("src/app/order-list.component.ts")).toEqual([
    "3 use order-list.component.ts#m:OrderListComponent.busy",
    "6 use order-list.component.ts#m:OrderListComponent.orders",
    "7 call order-list.component.ts#m:OrderListComponent.save",
    "7 call order-row.component.ts#t:OrderRowComponent",
    "7 use order-row.component.ts#m:OrderRowComponent.row",
    "7 use order-row.component.ts#m:OrderRowComponent.saved",
    "10 call money.pipe.ts#t:MoneyPipe",
    "10 use order-list.component.ts#m:OrderListComponent.total",
  ]);
});

test("each place in a template in quotes has its line in the source file", () => {
  expect(collected("src/app/order-row.component.ts")).toEqual([
    "7 use order-row.component.ts#m:OrderRowComponent.row",
    "7 use order.ts#m:Customer.name",
    "7 use order.ts#m:Order.customer",
    "9 use order-row.component.ts#m:OrderRowComponent.row",
    "9 use order-row.component.ts#m:OrderRowComponent.row",
    "9 use order-row.component.ts#m:OrderRowComponent.row",
    "9 use order-row.component.ts#m:OrderRowComponent.saved",
    "9 use order.ts#m:Order.total",
  ]);
  // A line break written as \n moves the second element of the template to no other line.
  expect(collected("src/app/badges.ts")).toEqual([
    "4 use badges.ts#m:OnBadgeComponent.on",
    "4 use badges.ts#m:OnBadgeComponent.on",
    "9 call badges.ts#t:OnBadgeComponent",
  ]);
});

test("what a template names is counted by where it leads", () => {
  const facts = relator.relations(join(ORDERS, "src/app/order-list.component.ts"), "src/app/order-list.component.ts");
  expect(facts.markup).toEqual({
    components: { project: 1, ambiguous: 0, other: 0 }, directives: { project: 0, ambiguous: 0 }, pipes: { project: 1, other: 0 },
    names: { project: 4, local: 2, other: 0 },
  });
  // A file without a template has no count at all.
  expect(relator.relations(join(ORDERS, "src/app/order.ts"), "src/app/order.ts")).not.toHaveProperty("markup");
});

test("installed packages of Angular change nothing that templates give", async () => {
  const fromTemplates = (model: Model) => relations(model).filter(r => r.includes(".~template ->"));
  const files = Object.fromEntries(readdirSync(join(ORDERS, "src/app")).map(f => [`src/app/${f}`, readFileSync(join(ORDERS, "src/app", f), "utf8")]));
  const bare = await exportModel(temp.project({ "package.json": JSON.stringify({ name: "p" }), ...files }, "bare"));
  const installed = await exportModel(temp.project({
    "package.json": JSON.stringify({ name: "p" }), ...files,
    "node_modules/@angular/core/package.json": JSON.stringify({ name: "@angular/core", version: "22.0.0", types: "index.d.ts" }),
    "node_modules/@angular/core/index.d.ts": "export declare function Component(o: object): ClassDecorator;\nexport declare function Pipe(o: object): ClassDecorator;\nexport declare function Input(o?: object): PropertyDecorator;\nexport declare function Output(): PropertyDecorator;\nexport declare class EventEmitter<T> { emit(value: T): void }\n/** A component of the library under a selector of the project. */\nexport declare class OrderRowLike { static ɵcmp: { selectors: [['app-order-row']] } }\n",
  }, "installed"));
  expect(fromTemplates(installed)).toEqual(fromTemplates(bare));
  expect(fromTemplates(bare).length).toBeGreaterThan(5);
});
