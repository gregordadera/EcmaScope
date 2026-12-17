import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, expect, test } from "vitest";
import { exportModel } from "../src/export.ts";
import { TempFolder } from "./temp.ts";

/**
 * A project reached through a link: a folder given by a path with a link in it, as on macOS, where the temporary folder lies
 * behind /var → /private/var. The compiler process may read the folder by the path behind the links only; nothing else is
 * allowed for it. A link to a folder is a junction on Windows (no rights needed), a symbolic link elsewhere.
 */

const temp = new TempFolder();
afterAll(() => temp.remove());

const analyzedAt = new Date("2026-01-01T00:00:00.000Z");

const files = {
  "package.json": `{ "name": "p" }`,
  ".gitignore": "stand-in/\n",
  "src/sum.ts": "export function total(): number {\n  return 1;\n}\n",
  "src/List.vue": "<script setup lang=\"ts\">\nimport { total } from './sum';\nfunction save() { return total(); }\n</script>\n<template><p @click=\"save\">{{ total() }}</p></template>\n",
  "src/main.ts": "import List from './List.vue';\nimport { total } from './sum';\nexport function start() { return [List, total()]; }\n",
  // The compiler process as it is, started from a file in the project: a program named through the link.
  "stand-in/worker.mjs": `await import(${JSON.stringify(pathToFileURL(fileURLToPath(new URL("../src/compiler/worker.ts", import.meta.url))).href)});\n`,
};

function linked(name: string): { real: string; link: string } {
  const real = temp.project(files, name);
  const link = join(temp.path, `${name} link`);
  symlinkSync(real, link, "junction");
  return { real, link };
}

test("a project given through a link has the model of its folder, .vue files and relations included", async () => {
  const { real, link } = linked("given");
  const [byLink, byFolder] = await Promise.all([exportModel(link, { analyzedAt }), exportModel(real, { analyzedAt })]);
  expect(JSON.stringify(byLink)).toBe(JSON.stringify(byFolder));
  expect(byLink.members.map(m => m.id)).toEqual(expect.arrayContaining(["m:p|src/List.vue#save", "m:p|src/sum#total"]));
  expect(byLink.memberEdgesCompact.rows.length).toBeGreaterThan(0);
}, 120_000);

test("a compiler process whose program is named through a link starts, and reads the project", async () => {
  const { real, link } = linked("program");
  const model = await exportModel(link, { analyzedAt, worker: join(link, "stand-in", "worker.mjs") });
  expect(JSON.stringify(model)).toBe(JSON.stringify(await exportModel(real, { analyzedAt })));
}, 120_000);
