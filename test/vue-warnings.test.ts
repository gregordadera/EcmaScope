import { afterAll, expect, test } from "vitest";
import { exportModel } from "../src/export.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

const SETUP = (script: string, template: string) => `<script setup lang="ts">\n${script}\n</script>\n<template>\n${template}\n</template>\n`;
const VUE_LIMIT = /Vue file|Vue Router|<template src>/;

let projects = 0;
const model = (files: Record<string, string>) => exportModel(temp.project(files, `project ${++projects}`));

test("templates that are not read, an old vue and what the templates name are told", async () => {
  const { warnings, analyses } = await model({
    "package.json": JSON.stringify({ name: "p", dependencies: { vue: "^2.7.14" } }),
    "src/Pug.vue": '<template lang="pug">\ndiv hello\n</template>\n<script setup lang="ts">\nconst a = 1;\n</script>\n',
    "src/Elsewhere.vue": '<template src="./elsewhere.html"></template>\n<script setup lang="ts">\nconst a = 1;\n</script>\n',
    "src/Row.vue": SETUP("const r = 1;", "<li>{{ r }}</li>"),
    "src/List.vue": SETUP("import Row from './Row.vue';\nconst n = 1;", "<ul v-trace><Row /><Unknown />{{ n }}</ul>"),
  });
  expect(warnings).toContain("2 templates were not read: src/Elsewhere.vue (<template src>), src/Pug.vue (not HTML)");
  expect(warnings).toContain("1 package with Vue files names vue below version 3; their templates are read as those of Vue 3: p");
  expect(warnings).toContain("Templates name 2 elements that are no HTML or SVG: 1 leads to a component of the project, 0 lead to a component of a library and have no relation, 0 fit more than one and have no relation, 1 fits none of the project and has no relation.");
  expect(warnings).toContain("Templates apply 1 directive with v- that Vue does not know and that leads to nothing that could be found.");
  expect(warnings.filter(w => w.includes("Nuxt"))).toEqual([]);
  expect(analyses.edges.limits.filter(l => VUE_LIMIT.test(l))).toHaveLength(3);
}, 60_000);

test("Nuxt: by its package or its config, with the elements that lead nowhere", async () => {
  const nuxt = "Nuxt imports components, composables and utilities by itself; these imports are not followed, and 2 elements of Vue templates fit no component and have no relation.";
  const page = SETUP("const n = 1;", "<NuxtLink /><AppHeader />{{ n }}");
  const byPackage = await model({ "package.json": JSON.stringify({ name: "p", devDependencies: { nuxt: "^3.12.0" } }), "pages/index.vue": page });
  expect(byPackage.warnings).toContain(nuxt);
  const byConfig = await model({ "package.json": JSON.stringify({ name: "p" }), "nuxt.config.ts": "export default {};\n", "pages/index.vue": page });
  expect(byConfig.warnings).toContain(nuxt);
}, 60_000);

test("a project without Vue files has none of these lines", async () => {
  const { warnings, analyses } = await model({
    "package.json": JSON.stringify({ name: "p", dependencies: { vue: "^2.7.14", nuxt: "^3.12.0" } }),
    "nuxt.config.ts": "export default {};\n",
    "src/a.ts": "export function f() { return 1; }\n",
  });
  expect(warnings.filter(w => /Vue|Nuxt|[Tt]emplate/.test(w))).toEqual([]);
  expect(analyses.edges.limits.filter(l => VUE_LIMIT.test(l) || /template/i.test(l))).toEqual([]);
}, 60_000);
