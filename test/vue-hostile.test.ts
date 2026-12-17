import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, test } from "vitest";
import { buildModel } from "../src/model/build.ts";
import type { Model } from "../src/model/model.ts";
import { analyze } from "../src/session/analyze.ts";
import { VERSION } from "../src/version.ts";
import { TempFolder } from "./temp.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const analyzedAt = new Date("2026-01-01T00:00:00Z");
const folder = new TempFolder();
afterAll(() => folder.remove());

/** The project, with what the repository cannot hold: files outside it and an installed vue that claims another version. */
function hostile(name: string): string {
  const root = join(folder.path, name, "hostile");
  cpSync(here("./fixtures/vue/hostile"), root, { recursive: true });
  writeFileSync(join(folder.path, name, "outside.ts"), "export function secretOutside() { return 1; }\n");
  mkdirSync(join(folder.path, name, "outside"));
  writeFileSync(join(folder.path, name, "outside", "template-helpers.d.ts"), "declare const secretHelper: number;\n");
  mkdirSync(join(root, "node_modules", "vue"), { recursive: true });
  writeFileSync(join(root, "node_modules", "vue", "package.json"), '{ "name": "vue", "version": "2.1.0", "main": "index.js" }');
  writeFileSync(join(root, "node_modules", "vue", "index.js"), "throw new Error('vue was loaded');\n");
  return root;
}

/** The same project without what is meant to harm: the options for Vue, the comments that set options, the installed vue. */
function plain(name: string): string {
  const root = hostile(name);
  for (const file of ["tsconfig.json", "tsconfig.base.json"]) {
    const config = JSON.parse(readFileSync(join(root, file), "utf8")) as Record<string, unknown>;
    delete config.vueCompilerOptions;
    writeFileSync(join(root, file), JSON.stringify(config, undefined, 2));
  }
  const vue = join(root, "src", "Hostile.vue");
  // Blank lines in their place: the lines of the rest stay.
  writeFileSync(vue, readFileSync(vue, "utf8").replace(/^<!-- @.*-->$/gm, ""));
  rmSync(join(root, "node_modules"), { recursive: true });
  return root;
}

const comparable = (m: Model) => JSON.stringify({ ...m, source: { ...m.source, revision: "", buildInputs: "" } });

test("options for Vue in the tsconfig and in a file, an installed vue and its plugins change nothing, and nothing of them runs", async () => {
  const root = hostile("a");
  const model = buildModel(await analyze(root), { analyzedAt, providerVersion: VERSION });
  const without = buildModel(await analyze(plain("b")), { analyzedAt, providerVersion: VERSION });
  expect(comparable(model)).toBe(comparable(without));
  expect(readdirSync(root).filter(f => f.startsWith("RAN-"))).toEqual([]);
  // What it is made of is read all the same.
  expect(model.members.map(m => m.id)).toEqual(expect.arrayContaining(["m:hostile|src/Hostile.vue#add", "m:hostile|src/Hostile.vue#~template", "m:hostile|src/Plain.vue#show"]));
}, 120_000);

test("nothing outside the project is read: not by <script src>, not by a comment that names another lib or typesRoot", async () => {
  const root = hostile("c");
  const model = buildModel(await analyze(root), { analyzedAt, providerVersion: VERSION });
  const text = JSON.stringify(model);
  expect(text).not.toMatch(/secretOutside|secretHelper/);
  expect(model.types.map(t => t.id)).toContain("t:hostile|src/Outside.vue");
  expect(existsSync(join(root, "RAN-plugin"))).toBe(false);
}, 120_000);

test("no file of EcmaScope's own reads the options of a project for Vue, or names the way the tools load plugins", () => {
  for (const file of readdirSync(here("../src"), { recursive: true, encoding: "utf8" }).filter(f => f.endsWith(".ts"))) {
    expect(readFileSync(join(here("../src"), file), "utf8"), file).not.toMatch(/createParsedCommandLine|CompilerOptionsResolver|resolvePlugins|resolveVueVersion|\.vueCompilerOptions/);
  }
});
