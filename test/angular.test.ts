import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, test } from "vitest";
import { exportModel } from "../src/export.ts";
import type { Model } from "../src/model/model.ts";
import { TempFolder } from "./temp.ts";
import { PASSED, validate, VALIDATOR } from "./validator.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const expected = here("./expected/angular.expected.json");
const analyzedAt = new Date("2026-01-01T00:00:00Z");
const folder = new TempFolder();
afterAll(() => folder.remove());
/** Away from this repository, whose installed packages its imports would find. */
const orders = join(folder.path, "orders");
cpSync(here("./fixtures/angular/orders"), orders, { recursive: true });

/** Revision and stamp hold the versions of EcmaScope and the compiler: compared for their form only. */
function comparable(model: Model): Model {
  const { revision, buildInputs } = model.source;
  return {
    ...model,
    source: { ...model.source, providerVersion: "*", revision: revision.replace(/[0-9a-f]{32}/g, "*"), ...(buildInputs === undefined ? {} : { buildInputs: buildInputs.replace(/[0-9a-f]{64}/, "*") }) },
  };
}

test("the Angular project becomes the expected model", async () => {
  const text = `${JSON.stringify(comparable(await exportModel(orders, { analyzedAt })), undefined, 2)}\n`;
  // To renew it after a change of the mapping: UPDATE_EXPECTED=1 npm test, then read the difference.
  if (process.env.UPDATE_EXPECTED) writeFileSync(expected, text);
  expect(JSON.parse(text)).toEqual(JSON.parse(readFileSync(expected, "utf8")));
});

test("the template file is the second file of its type, and ~template points to it", async () => {
  const model = await exportModel(orders, { analyzedAt });
  const type = model.types.find(t => t.name === "OrderListComponent")!;
  expect(type.files.map(f => f.path)).toEqual(["src/app/order-list.component.ts", "src/app/order-list.component.html"]);
  const template = model.members.find(m => m.id === `${type.id.replace(/^t:/, "m:")}.~template`)!;
  expect(template).toMatchObject({ kind: "method", nativeKind: "template", file: 1, start: 1, end: 10 });
  expect(template.modifiers).toBeUndefined();
});

test("every line a declaration claims exists and holds it, in the template files too", async () => {
  const model = await exportModel(orders, { analyzedAt });
  const types = new Map(model.types.map(t => [t.id, t]));
  for (const m of model.members) {
    const { path } = types.get(m.type)!.files[m.file]!;
    const lines = readFileSync(join(orders, path), "utf8").split("\n").slice(m.start - 1, m.end);
    expect(lines).toHaveLength(m.end - m.start + 1);
    expect(m.loc).toBeLessThanOrEqual(lines.filter(l => l.trim() !== "").length);
  }
});

test("a changed template file gives another revision", async () => {
  const before = (await exportModel(orders, { analyzedAt })).source.revision;
  const html = join(orders, "src/app/order-list.component.html");
  const text = readFileSync(html, "utf8");
  writeFileSync(html, text.replace("Orders", "All orders"));
  try {
    expect((await exportModel(orders, { analyzedAt })).source.revision).not.toBe(before);
  } finally {
    writeFileSync(html, text);
  }
});

test.skipIf(!VALIDATOR)("codecivitas validate --strict accepts the model with a second file", async () => {
  const file = join(folder.path, "orders.json");
  writeFileSync(file, JSON.stringify(await exportModel(orders, { analyzedAt })));
  expect(validate(file)).toEqual(PASSED);
});

test("what templates name is summed in warnings, and their limits are named; a project without templates has neither", async () => {
  const model = await exportModel(orders, { analyzedAt });
  // The orders apply no directive of the project: that line is left out, as is any that would only count zeros.
  expect(model.warnings.filter(w => /^(Templates|Expressions in templates) /.test(w)).map(w => w.split(" ").slice(0, 2).join(" "))).toEqual(["Templates name", "Templates use", "Expressions in"]);
  expect(model.analyses.edges.limits.some(l => l.includes("~template"))).toBe(true);
  const shop = await exportModel(here("./fixtures/shop"), { analyzedAt });
  expect(shop.warnings.filter(w => /templates?\b/i.test(w))).toEqual([]);
  expect(shop.analyses.edges.limits.some(l => l.includes("~template"))).toBe(false);
});
