import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, beforeAll, expect, test } from "vitest";
import { exportModel } from "../src/export.ts";
import { CASES } from "./cases.ts";
import { ids, TempFolder } from "./temp.ts";

const expected = fileURLToPath(new URL("./expected/ids.txt", import.meta.url));
const temp = new TempFolder();
let root: string, all: string[];
beforeAll(async () => {
  root = temp.project(CASES, "one");
  all = ids(await exportModel(root));
});
afterAll(() => temp.remove());

test("every case has the ID it always had", () => {
  if (process.env.UPDATE_EXPECTED) writeFileSync(expected, `${all.join("\n")}\n`);
  expect(all).toEqual(readFileSync(expected, "utf8").trimEnd().split("\n"));
});

test("no ID stands for two things, and each splits at the first | and the first #", () => {
  expect(new Set(all).size).toBe(all.length);
  for (const id of all) expect(id).toMatch(/^(p:[^|#]+|t:[^|#]+\|[^|#]+(#.+)?|m:[^|#]+\|[^|#]+#.+)$/u);
});

test("another folder and another order of writing give the same IDs", async () => {
  const other = temp.project(Object.fromEntries(Object.entries(CASES).reverse()), join("an other place", "two"));
  expect(ids(await exportModel(other))).toEqual(all);
});

test("other extensions give the same IDs", async () => {
  const renamed = (path: string) => path.replace("src/Cart.ts", "src/Cart.tsx").replace("whole.cjs", "whole.js").replace("a/src/index.ts", "a/src/index.mts");
  const files = Object.fromEntries(Object.entries(CASES).map(([path, text]) => [renamed(path), text]));
  expect(ids(await exportModel(temp.project(files, "three")))).toEqual(all);
});

test.each(["packages/core", "packages/core/package.json", "packages/core/src", "packages/a", "packages/nameless", "packages", "apps/web", "apps/web/app/(shop)"])(
  "entering at %s gives IDs of the whole", async entry => {
    const part = ids(await exportModel(join(root, entry)));
    expect(part.length).toBeGreaterThan(2);
    expect(part.filter(id => !all.includes(id))).toEqual([]);
  });

test("new code above and other quotes lose no ID", async () => {
  const file = "packages/core/src/cases.ts";
  const text = CASES[file]!.replace("'quoted-name'", `"quoted-name"`).replace("'plain'", "plain").replace("'dark-blue'", `"dark-blue"`).replace("[ Symbol.toStringTag ]", "[Symbol.toStringTag]");
  expect(text).not.toBe(CASES[file]);
  const now = ids(await exportModel(temp.project({ ...CASES, [file]: `export function added() {}\n${text}` }, "four")));
  expect(all.filter(id => !now.includes(id))).toEqual([]);
  expect(now.filter(id => !all.includes(id))).toEqual(["m:@ids/core|src/cases#added"]);
});

test("installed packages change no ID", async () => {
  const installed = { "node_modules/some-lib/package.json": `{"name":"some-lib","types":"i.d.ts"}`, "node_modules/some-lib/i.d.ts": "export interface Theme { base: 1 }" };
  expect(ids(await exportModel(temp.project({ ...CASES, ...installed }, "five")))).toEqual(all);
});

test("the rule of IDs stands in two places: compiler/keys.ts for keys, model/ids.ts for the rest", () => {
  const src = fileURLToPath(new URL("../src", import.meta.url));
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).map(f => f.replaceAll("\\", "/")).filter(f => f.endsWith(".ts"));
  /**
   * Texts in the code (strings, parts of templates, patterns) that write a prefix of a place or an ID (`t:`, `[tm]:`, `"t"`),
   * the end of a static member or a constructor, or between two values the `#` or `|` that joins the parts of an ID.
   * A search, not a proof: `"#"` alone, `.join("#")` or `slice(2)` on a variable slip through.
   */
  const written = (file: string) => {
    const found: string[] = [];
    const visit = (node: ts.Node): void => {
      const isText = ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) || ts.isRegularExpressionLiteral(node);
      if (isText && /^[\^/]*\[?[tmp]+\]?:|^[tmp]$|\(static\)|\.constructor/.test(node.text) || ts.isTemplateMiddle(node) && /^[#|]$/.test(node.text)) {
        found.push(`${file}: ${node.text}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, readFileSync(join(src, file), "utf8"), ts.ScriptTarget.Latest, true));
    return found;
  };
  expect(files.filter(f => f !== "compiler/keys.ts" && f !== "model/ids.ts").flatMap(written)).toEqual([]);
  // The search finds what it looks for.
  expect(written("compiler/keys.ts").length).toBeGreaterThan(2);
});
