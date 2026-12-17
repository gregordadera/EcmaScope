import { afterAll, expect, test } from "vitest";
import { exportModel } from "../src/export.ts";
import type { ModelHttpCall } from "../src/model/model.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

/** An entry as the cases in http.test.ts write it: `client VERB path @ member :line`. */
function written(c: ModelHttpCall): string {
  const verb = c.verb ?? `{${c.verbExpression}}`, path = c.path ?? `{${c.pathExpression}}`;
  return `${c.client} ${verb} ${path}${c.baseKnown === false ? " (open)" : ""} @ ${(c.member ?? c.type ?? "-").replace(/^[tm]:p\|/, "")} :${c.line}`;
}

test("HTTP calls in Vue files: <script setup> and a method of the options API give the .vue file, its line and the member", async () => {
  const model = await exportModel(temp.project({
    "package.json": JSON.stringify({ name: "p" }),
    "src/Setup.vue": '<script setup lang="ts">\nconst id = 1;\nfunction load() {\n  return fetch(`/api/orders/${id}`);\n}\nfetch("/api/ping");\n</script>\n<template>\n  <b @click="load">x</b>\n</template>\n',
    "src/Options.vue": '<template>\n  <i @click="save()">x</i>\n</template>\n<script>\nexport default {\n  methods: {\n    save() {\n      return fetch("/api/orders", { method: "POST" });\n    },\n  },\n};\n</script>\n',
    // A call written in the template is no entry: there the tools write `api.value.get`. Documented in docs/mapping.md.
    "src/Template.vue": '<script setup lang="ts">\nimport axios from "axios";\nconst api = axios.create({ baseURL: "/api" });\nfunction all() {\n  return api.get("/orders");\n}\n</script>\n<template>\n  <b @click="api.get(\'/orders/1\')">{{ all }}</b>\n</template>\n',
  }, "vue http"));
  expect(model.analyses.httpCalls.items.map(written)).toEqual([
    "fetch POST /api/orders @ src/Options.vue#save :8",
    "fetch GET /api/orders/${id} @ src/Setup.vue#load :4",
    "fetch GET /api/ping @ src/Setup.vue#~top :6",
    "axios GET /api/orders @ src/Template.vue#all :5",
  ]);
  const files = model.analyses.httpCalls.items.map(c => c.file);
  expect(files).toEqual(["src/Options.vue", "src/Setup.vue", "src/Setup.vue", "src/Template.vue"]);
}, 60_000);
