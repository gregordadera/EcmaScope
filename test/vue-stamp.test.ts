import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { exportModel } from "../src/export.ts";
import { findEntry } from "../src/intake/project.ts";
import { analyze } from "../src/session/analyze.ts";
import { isSame, take } from "../src/session/stamp.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

const files = {
  "package.json": `{ "name": "app" }`,
  "package-lock.json": `{ "lockfileVersion": 3 }`,
  "src/main.ts": "import App from './App.vue';\nexport const app = App;\n",
  "src/App.vue": "<script setup lang=\"ts\">\nconst total = 1;\n</script>\n<template><p>{{ total }}</p></template>\n",
};

const stamp = async (root: string) => (await exportModel(root)).source.buildInputs;

test("a changed or new .vue changes the stamp; saving it again does not", async () => {
  const root = temp.project(files, "stamp");
  const before = await stamp(root);
  expect(before).toMatch(/^sha256:/);
  const app = join(root, "src/App.vue");
  writeFileSync(app, files["src/App.vue"]);
  expect(await stamp(root), "saved again").toBe(before);
  // A change in the template alone is a change.
  writeFileSync(app, files["src/App.vue"].replace("{{ total }}", "{{ total + 1 }}"));
  expect(await stamp(root), "changed").not.toBe(before);
  writeFileSync(app, files["src/App.vue"]);
  expect(await stamp(root), "changed back").toBe(before);
  const added = join(root, "src/Other.vue");
  writeFileSync(added, "<template><b /></template>\n");
  expect(await stamp(root), "new").not.toBe(before);
  rmSync(added);
  expect(await stamp(root)).toBe(before);
}, 120_000);

test("the snapshot of an analysis sees a new and a changed .vue", async () => {
  const root = temp.project(files, "snapshot");
  let taken: ReturnType<typeof take> | undefined;
  await analyze(root, { onProject: project => (taken = take(project)) });
  const { snapshot } = taken!;
  expect(snapshot.walked.sources).toContain("src/App.vue");
  expect(await isSame(findEntry(root), snapshot)).toBe(true);
  const added = join(root, "src/Other.vue");
  writeFileSync(added, "<template><b /></template>\n");
  expect(await isSame(findEntry(root), snapshot), "new").toBe(false);
  rmSync(added);
  expect(await isSame(findEntry(root), snapshot)).toBe(true);
  appendFileSync(join(root, "src/App.vue"), "<!-- more -->\n");
  expect(await isSame(findEntry(root), snapshot), "changed").toBe(false);
}, 120_000);
