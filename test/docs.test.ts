import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { ROOT } from "./mcp.ts";

const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
const PAGES = ["README.md", "SECURITY.md", "CHANGELOG.md", "docs/setup.md", "docs/troubleshooting.md", "docs/example.md", "docs/mapping.md"];

test("links between the pages lead to files that exist", () => {
  const broken: string[] = [];
  for (const page of PAGES) {
    for (const [, target] of read(page).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(https?:|mailto:|#)/.test(target!) || target!.startsWith("../../")) continue;
      const file = join(ROOT, dirname(page), target!.replace(/#.*$/, ""));
      if (!existsSync(file)) broken.push(`${page}: ${target}`);
    }
  }
  expect(broken).toEqual([]);
});

test("every place of the code SECURITY.md names exists, with the name it gives", () => {
  const text = read("SECURITY.md");
  const files = [...new Set([...text.matchAll(/`(src\/[\w/.-]+\.ts)`/g)].map(m => m[1]!))];
  expect(files.length).toBeGreaterThan(5);
  for (const file of files) expect(existsSync(join(ROOT, file)), file).toBe(true);
  // A name given beside a file, as "`workerPermissions` in `src/compiler/client.ts`", stands in that file.
  for (const [, names, file] of text.matchAll(/((?:`\w+`(?:,|\s+and|\s+or)?\s?)+)\s+in\s+`(src\/[\w/.-]+\.ts)`/g)) {
    const code = read(file!);
    for (const [, name] of names!.matchAll(/`(\w+)`/g)) expect(code, `${name} in ${file}`).toMatch(new RegExp(`\\b${name}\\b`));
  }
  const client = read("src/compiler/client.ts");
  for (const flag of ["--permission", "--no-experimental-sqlite", "--trace-event-file-pattern", "--diagnostic-dir", "--freeze-flags-after-init", "--disable-sigusr1", "--disallow-code-generation-from-strings", "--max-old-space-size", "--allow-fs-read"]) expect(client).toContain(flag);
  for (const flag of ["--allow-fs-write", "--allow-child-process", "--allow-worker", "--allow-addons", "--allow-wasi"]) expect(client).not.toContain(flag);
});

test("the example is the model of the shop", () => {
  const text = read("docs/example.md");
  const model = JSON.parse(read("test/expected/shop.expected.json")) as {
    source: { counts: Record<string, number>; parts: string[] };
    types: { id: string }[];
    members: { id: string }[];
    memberEdgesCompact: { kinds: string[]; rows: number[][] };
    warnings: string[];
  };
  const ids = new Set([...model.types, ...model.members].map(x => x.id));
  const named = [...text.matchAll(/"([tm]:@example\/shop\|[^"]+)"/g)].map(m => m[1]!);
  expect(named.length).toBeGreaterThan(5);
  for (const id of named) expect(ids, id).toContain(id);

  const { counts } = model.source;
  expect(text).toContain(`"counts": { ${Object.entries(counts).map(([k, n]) => `"${k}": ${n}`).join(", ")} }`);
  expect(text).toContain(`${counts.projects} projects, ${counts.types} types, ${counts.members} members, ${counts.edges! + counts.memberEdges!} relations`);
  for (const w of model.warnings) expect(text).toContain(`warning: ${w}`);
  expect(text).toContain(`"parts": [${model.source.parts.map(p => `"${p}"`).join(", ")}]`);

  const cart = JSON.parse(/```json\n(\{\n {2}"id": "t:@example\/shop\|src\/orders\/cart#Cart",[\s\S]*?\n\})\n```/.exec(text)![1]!) as { id: string };
  expect(model.types.find(t => t.id === cart.id)).toEqual(cart);

  // The rows the text explains.
  const position = (end: string) => model.members.findIndex(m => m.id.endsWith(end));
  const [total, discount, calculate] = [position("cart#Cart.total"), position("cart#Cart.#discount"), position("pricing#calculateTotal")];
  expect(text).toContain(`Member ${total} is \`Cart.total\`. It uses member ${discount}`);
  expect(text).toContain(`calls member ${calculate},`);
  const { kinds, rows } = model.memberEdgesCompact;
  expect(rows).toContainEqual([total, discount, kinds.indexOf("use"), 1]);
  expect(rows).toContainEqual([total, calculate, kinds.indexOf("call"), 1]);
  expect(text).toContain(`[${total}, ${discount}, ${kinds.indexOf("use")}, 1], [${total}, ${calculate}, ${kinds.indexOf("call")}, 1]`);
});

test("public pages name no folder of the machine they were written on, and no private one of the repository", () => {
  const roots = [ROOT, dirname(ROOT), homedir()].flatMap(p => [p, p.replace(/\\/g, "/")]).filter(p => p.length > 3);
  for (const page of PAGES) {
    const text = read(page);
    for (const root of roots) expect(text, page).not.toContain(root);
    expect(text, page).not.toMatch(/\b(konzept|prompts)\/|CLAUDE\.md|UEBERGABE_/);
  }
});
