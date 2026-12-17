import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, test } from "vitest";
import { buildModel } from "../src/model/build.ts";
import { analyze } from "../src/session/analyze.ts";
import { VERSION } from "../src/version.ts";
import { TempFolder } from "./temp.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const analyzedAt = new Date("2026-01-01T00:00:00Z");
const folder = new TempFolder();
afterAll(() => folder.remove());

/** The project with what the repository cannot hold: a file beside it, a link out of it, large and deep templates. */
function hostile(name: string): string {
  const root = join(folder.path, name, "hostile");
  cpSync(here("./fixtures/angular/hostile"), root, { recursive: true });
  writeFileSync(join(folder.path, name, "outside.html"), "<b>outside the project</b>");
  writeFileSync(join(root, ".env"), "TOKEN=not-a-template\n");
  mkdirSync(join(folder.path, name, "elsewhere"));
  writeFileSync(join(folder.path, name, "elsewhere", "link.html"), "<b>behind a link</b>");
  symlinkSync(join(folder.path, name, "elsewhere"), join(root, "src", "app", "linked"), "junction");
  writeFileSync(join(root, "src", "app", "large.html"), `<p>${"x".repeat(2 * 1024 * 1024)}</p>`);
  writeFileSync(join(root, "src", "app", "deep.html"), `${"<div>".repeat(10_000)}<button (click)="save()"></button>${"</div>".repeat(10_000)}`);
  return root;
}

const root = hostile("a");
const analysis = await analyze(root);
const model = buildModel(analysis, { analyzedAt, providerVersion: VERSION });
const notRead = analysis.read.files.flatMap(f => (f.templatesNotRead ?? []).map(t => `${t.path} (${t.reason})`));

test("templates outside the project, by path or by link, and files that are no template are not read, each with its reason", () => {
  expect(notRead).toEqual(expect.arrayContaining([
    "../../../outside.html (outside the folder)",
    "/etc/hosts.html (absolute path)",
    "C:\\Windows\\win.html (absolute path)",
    "../../secret.ts (not an .html, .htm or .svg file)",
    "../../.env (not an .html, .htm or .svg file)",
    "./missing.html (not found)",
    "./linked/link.html (outside the folder)",
    "./large.html (larger than 2 MB)",
    "src/app/hostile.component.ts (no written text)",
  ]));
  const warning = model.warnings.find(w => w.includes("templates were not read"));
  expect(warning).toMatch(/^\d+ templates were not read: /);
});

test("a selector or pipe name that is no written text is named, and nothing is matched to it", () => {
  expect(model.warnings).toContain("2 components, directives or pipes have a selector or name that is no written text; templates are not matched to them: HiddenComponent in src/app/hidden.ts, HiddenPipe in src/app/hidden.ts");
  expect(analysis.related.files.find(f => f.path === "src/app/hidden.ts")?.relations.filter(r => r.from.endsWith("~template"))).toEqual([]);
});

test("a template of ten thousand nested elements costs neither the export nor the code of its component", () => {
  const deep = model.types.find(t => t.name === "DeepComponent")!;
  expect(model.members.filter(m => m.type === deep.id).map(m => m.name)).toContain("save");
  // Read, or named with its reason: never lost without a word.
  const template = model.members.find(m => m.type === deep.id && m.name === "~template");
  if (!template) expect(notRead).toContain("./deep.html (nested too deeply)");
});

test("no code of the project runs: not its builder, not the plugins of its tsconfig", () => {
  expect(readdirSync(root).filter(name => name.startsWith("RAN-"))).toEqual([]);
  expect(existsSync(join(root, "RAN-builder"))).toBe(false);
});

test("angular.json and angularCompilerOptions change nothing: they are not read", async () => {
  const other = hostile("b");
  rmSync(join(other, "angular.json"));
  const tsconfig = JSON.parse(readFileSync(join(other, "tsconfig.json"), "utf8")) as Record<string, unknown>;
  delete tsconfig.angularCompilerOptions;
  writeFileSync(join(other, "tsconfig.json"), JSON.stringify(tsconfig));
  const without = buildModel(await analyze(other), { analyzedAt, providerVersion: VERSION });
  const comparable = (m: typeof model) => JSON.stringify({ ...m, source: { ...m.source, revision: "", buildInputs: "" } });
  expect(comparable(without)).toBe(comparable(model));
  // And no file of EcmaScope's own names them.
  for (const file of readdirSync(here("../src"), { recursive: true, encoding: "utf8" }).filter(f => f.endsWith(".ts"))) {
    expect(readFileSync(join(here("../src"), file), "utf8"), file).not.toMatch(/angular\.json|angularCompilerOptions/);
  }
});
