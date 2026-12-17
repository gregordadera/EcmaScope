import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, expect, test } from "vitest";
import { exportModel } from "../src/export.ts";
import { FRESH_MS, MAX_BYTES } from "../src/limits.ts";
import { answerOf, oldClient } from "./mcp.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

/** An app that names Angular, with a template in a file of its own, and a package beside it that does not name Angular. */
const files = {
  "package.json": `{ "name": "shop", "private": true, "workspaces": ["app", "docs"] }`,
  "app/package.json": `{ "name": "app", "dependencies": { "@angular/core": "22.0.0" } }`,
  "app/src/cart.component.ts": [
    `import { Component } from "@angular/core";`,
    `@Component({ selector: "app-cart", templateUrl: "./cart.component.html" })`,
    `export class CartComponent { total = 0; }`,
  ].join("\n"),
  "app/src/cart.component.html": "<p>{{ total }}</p>\n",
  "app/src/unused.html": "<p>not a template of anything</p>\n",
  "docs/package.json": `{ "name": "docs" }`,
  "docs/index.html": "<h1>Docs</h1>\n",
};

const stamp = async (root: string) => (await exportModel(root)).source.buildInputs;

test("a changed, new or deleted template file changes the stamp; saving it again does not", async () => {
  const root = temp.project(files, "stamp");
  const model = await exportModel(root);
  expect(model.members.map(m => m.id)).toContain("m:app|src/cart.component#CartComponent.~template");
  const before = model.source.buildInputs;
  expect(before).toMatch(/^sha256:/);
  const template = join(root, "app/src/cart.component.html");

  writeFileSync(template, files["app/src/cart.component.html"]);
  expect(await stamp(root), "saved again").toBe(before);

  appendFileSync(template, "<p>{{ total + 1 }}</p>\n");
  expect(await stamp(root), "changed").not.toBe(before);
  writeFileSync(template, files["app/src/cart.component.html"]);
  expect(await stamp(root), "changed back").toBe(before);

  rmSync(template);
  expect(await stamp(root), "deleted").not.toBe(before);
  writeFileSync(template, files["app/src/cart.component.html"]);

  // A template that a component will name later: it counts before any component names it.
  const added = join(root, "app/src/list.component.html");
  writeFileSync(added, "<ul></ul>\n");
  expect(await stamp(root), "new").not.toBe(before);
  rmSync(added);
  expect(await stamp(root)).toBe(before);
}, 120_000);

test("an .html in a package that does not name Angular changes nothing; one in the app counts, a template or not", async () => {
  const root = temp.project(files, "foreign");
  const before = await stamp(root);
  appendFileSync(join(root, "docs/index.html"), "<p>more</p>\n");
  expect(await stamp(root), "docs/index.html").toBe(before);
  // Which file is a template only the compiler tells; the stamp is taken without it, so every such file of the app counts.
  appendFileSync(join(root, "app/src/unused.html"), "<p>more</p>\n");
  expect(await stamp(root), "app/src/unused.html").not.toBe(before);
}, 60_000);

test("a package that leaves Angular to the package.json at the top of its workspace has its templates counted", async () => {
  const root = temp.project({
    "package.json": `{ "name": "clients", "private": true, "workspaces": ["libs/*"], "devDependencies": { "@angular/core": "22.0.0" } }`,
    "libs/ui/package.json": `{ "name": "@clients/ui" }`,
    "libs/ui/src/button.component.ts": `import { Component } from "@angular/core";\n@Component({ selector: "ui-button", templateUrl: "./button.component.html" })\nexport class ButtonComponent {}`,
    "libs/ui/src/button.component.html": "<button></button>\n",
  }, "workspace");
  const before = await stamp(root);
  appendFileSync(join(root, "libs/ui/src/button.component.html"), "<span></span>\n");
  expect(await stamp(root)).not.toBe(before);
}, 60_000);

test("of a file larger than 2 MB the stamp counts that it is there: the compiler does not read it as a template", async () => {
  const root = temp.project(files, "large");
  const large = join(root, "app/src/large.svg");
  writeFileSync(large, `<svg>${" ".repeat(MAX_BYTES)}</svg>`);
  const before = await stamp(root);
  appendFileSync(large, "<g></g>");
  expect(await stamp(root), "larger still").toBe(before);
  writeFileSync(large, "<svg></svg>");
  expect(await stamp(root), "small enough to read").not.toBe(before);
  rmSync(large);
  expect(await stamp(root), "gone").not.toBe(before);
}, 120_000);

test("a project without Angular keeps its stamp: an .html there is no input", async () => {
  const root = temp.project({ "package.json": `{ "name": "site" }`, "src/a.ts": "export class A {}", "index.html": "<p></p>\n" }, "plain");
  const before = await stamp(root);
  appendFileSync(join(root, "index.html"), "<p>more</p>\n");
  expect(await stamp(root)).toBe(before);
}, 60_000);

test("over MCP a changed template gives a new model: from the analysis in memory, and from the revision alone", async () => {
  const root = temp.project(files, "mcp");
  const template = join(root, "app/src/cart.component.html");
  mkdirSync(join(temp.path, "out"), { recursive: true });
  const out = (name: string) => join(temp.path, "out", `${name}.model.json`);

  const server = await oldClient();
  const call = async (args: Record<string, unknown>) => answerOf(await server.client.callTool({ name: "export_model", arguments: args }));
  const info = async () => answerOf(await server.client.callTool({ name: "server_info", arguments: {} }));
  let first: string;
  try {
    first = (await call({ sessionId: root, outputPath: out("first") })).revision as string;
    expect(await call({ sessionId: root, outputPath: out("same"), unlessRevision: first })).toMatchObject({ unchanged: true });

    // The session holds the analysis; it looks at the inputs again once FRESH_MS have passed.
    appendFileSync(template, "<p>{{ total * 2 }}</p>\n");
    await sleep(FRESH_MS + 200);
    const changed = await call({ sessionId: root, outputPath: out("changed"), unlessRevision: first });
    expect(changed.unchanged).toBeUndefined();
    expect(changed.revision).not.toBe(first);
    expect((await info()).projects).toMatchObject({ items: [{ sessionId: root, state: "current", analyses: 2 }] });
    writeFileSync(template, files["app/src/cart.component.html"]);
  } finally {
    await server.close();
  }

  // A server that just started tells it from the stamp, without an analysis: the same template gives the same stamp.
  const fresh = await oldClient();
  const freshCall = async (args: Record<string, unknown>) => answerOf(await fresh.client.callTool({ name: "export_model", arguments: args }));
  try {
    appendFileSync(join(root, "docs/index.html"), "<p>more</p>\n");
    expect(await freshCall({ sessionId: root, outputPath: out("again"), unlessRevision: first })).toMatchObject({ unchanged: true, loaded: false });
    appendFileSync(template, "<p>{{ total * 3 }}</p>\n");
    const answer = await freshCall({ sessionId: root, outputPath: out("again"), unlessRevision: first });
    expect(answer.unchanged).toBeUndefined();
    expect(answer.revision).not.toBe(first);
  } finally {
    await fresh.close();
  }
}, 180_000);
