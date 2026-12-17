import { cpSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, test } from "vitest";
import { exportModel } from "../src/export.ts";
import { TempFolder } from "./temp.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const folder = new TempFolder();
afterAll(() => folder.remove());
/** Away from this repository, whose installed packages its imports would find. */
const root = join(folder.path, "routes");
cpSync(here("./fixtures/angular/routes"), root, { recursive: true });
const model = await exportModel(root, { analyzedAt: new Date("2026-01-01T00:00:00Z") });
const roleOf = (name: string) => model.types.find(t => t.name === name)?.role;

test("the component of a route is a page, in each form a route names it", () => {
  for (const name of ["HomeComponent", "LazyComponent", "DefaultComponent", "AloneComponent", "AwaitedComponent"]) {
    expect([name, roleOf(name)]).toEqual([name, { value: "Page", source: "fact" }]);
  }
});

test("the component an app starts with is a view, by bootstrapApplication and by bootstrap of a module", () => {
  expect(roleOf("AppComponent")).toEqual({ value: "View", source: "fact" });
  expect(roleOf("LegacyComponent")).toEqual({ value: "View", source: "fact" });
});

test("loadChildren gives no role, nor does a route in a file without the router", () => {
  expect(roleOf("AdminModule")).toBeUndefined();
  expect(roleOf("MenuComponent")).toBeUndefined();
});

test("@ai role=\"none\" comes before the code", () => {
  const quiet = model.types.find(t => t.name === "QuietComponent")!;
  expect(quiet.role).toBeUndefined();
  expect(quiet.roleExplicitlyNone).toBe(true);
});

test("the rules of roles from code are named, each with its sentence", () => {
  const facts = model.analyses.roles.rules.filter(r => r.source === "fact").map(r => r.value);
  expect(facts).toEqual(["Page", "View"]);
  expect(model.analyses.roles.values).toEqual(expect.arrayContaining([{ value: "Page", types: 5 }, { value: "View", types: 2 }]));
});
