import { expect, test } from "vitest";
import { isDeclaration, isJavaScript, isMinifiedName, isPlainJavaScript, isSource, isTypeScriptSource, isVue, notReadYet, pageModule, withoutExtension } from "../src/files.ts";

/** Each question about a kind of file, for each kind: what it answers today. A change here changes what is read and how. */
test("each question about a file answers as it did where it was asked before", () => {
  const paths = ["a.ts", "a.mts", "a.cts", "a.tsx", "a.d.ts", "a.d.mts", "a.D.TS", "a.js", "a.mjs", "a.cjs", "a.jsx", "a.min.js", "a.vue", "a.svelte", "a.css", "a.json"];
  const questions = { isSource, isVue, isDeclaration, isTypeScriptSource, isJavaScript, isPlainJavaScript, isMinifiedName };
  const answers = Object.fromEntries(Object.entries(questions).map(([name, ask]) => [name, paths.filter(ask).join(" ")]));
  expect(answers).toEqual({
    // A Vue file is a source of its own kind: TypeScript or not by its scripts, never a declaration file.
    isSource: "a.ts a.mts a.cts a.tsx a.d.ts a.d.mts a.D.TS a.js a.mjs a.cjs a.jsx a.min.js a.vue",
    isVue: "a.vue",
    isDeclaration: "a.d.ts a.d.mts a.D.TS",
    isTypeScriptSource: "a.ts a.mts a.cts a.tsx",
    isJavaScript: "a.js a.mjs a.cjs a.jsx a.min.js",
    isPlainJavaScript: "a.js a.mjs a.cjs a.min.js",
    isMinifiedName: "a.min.js",
  });
  expect(paths.map(notReadYet).filter(e => e !== undefined)).toEqual([".svelte"]);
  expect(notReadYet("A.SVELTE")).toBe(".svelte");
  expect(isSource("A.VUE") && isVue("A.VUE")).toBe(true);
  expect(["src/a.ts", "src/a.d.ts", "src/a.D.MTS", "src/a.tsx", "src/a.mjs", "src/a.vue", "src/a.d.js", "src/a.d.tsx", "a.b.ts"].map(withoutExtension))
    .toEqual(["src/a", "src/a", "src/a", "src/a", "src/a", "src/a.vue", "src/a.d", "src/a.d", "a.b"]);
  expect(["app/page.tsx", "app/page.js", "app/page.mjs", "app/page.d.ts", "middleware.ts"].map(pageModule)).toEqual(["app/page", "app/page", undefined, undefined, "middleware"]);
});
