import { cpSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, test } from "vitest";
import { exportModel } from "../src/export.ts";
import { SOURCES } from "../src/model/model.ts";
import { CASES } from "./cases.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

/** Every text that stands under the key `source` anywhere in a value: where a value comes from. */
function sourcesIn(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) sourcesIn(item, found);
  else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      if (key === "source" && typeof item === "string") found.add(item);
      else sourcesIn(item, found);
    }
  }
  return found;
}

test("a model names where its values come from in the words of the contract, and in no others", async () => {
  const shop = join(temp.path, "shop");
  cpSync(fileURLToPath(new URL("./fixtures/shop", import.meta.url)), shop, { recursive: true });
  const next = temp.project({ "package.json": '{"name":"web","scripts":{"dev":"next dev"}}', "app/page.tsx": "export default function Page() {}\n" }, "web");
  const found = new Set<string>();
  for (const root of [shop, next, temp.project(CASES, "cases")]) sourcesIn(await exportModel(root), found);
  expect([...found].filter(s => !(SOURCES as readonly string[]).includes(s))).toEqual([]);
  // The test sees something: rules, roles written in the code and package.json.
  expect([...found].sort()).toEqual(["explicit", "rule"]);
});
