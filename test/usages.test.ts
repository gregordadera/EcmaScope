import { afterAll, expect, test } from "vitest";
import { MAX_LINES } from "../src/limits.ts";
import { buildModel } from "../src/model/build.ts";
import type { Model } from "../src/model/model.ts";
import { answer, LINES_KEPT } from "../src/query/answers.ts";
import { QueryIndex } from "../src/query/index.ts";
import { analyze } from "../src/session/analyze.ts";
import { USAGES } from "./cases.ts";
import { answerOf, errorOf, oldClient } from "./mcp.ts";
import { indexOf, shopCopy } from "./queries.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

let projects = 0;
const project = (files: Record<string, string>) => temp.project({ "package.json": '{"name":"p"}', ...files }, `project ${++projects}`);
const short = (id: string) => id.replace(/^[tm]:p\|/, "");

interface Item { id: string; kind: string; count: number; lines?: number[]; moreLines?: number; via?: string; test?: true; file: string; line: number }
interface Usages {
  note?: string; resolved?: false;
  users: Record<"direct" | "indirect" | "possible", { production: number; tests: number }>;
  usedBy: { items: Item[]; count: number; totalFound: number; truncated: boolean };
  possible?: { items: Item[] }; implementations?: { items: Item[] };
  completeness: { state: string; reasons?: string[] };
}

test.each(USAGES)("find_usages: $form", async ({ files, symbol, users, usedBy, possible, implementations, note = [], state }) => {
  const index = await indexOf(project(files));
  const found = answer(index, { tool: "find_usages", symbol }) as Usages;
  const [direct, indirect, maybe] = users;
  expect(found.users).toEqual({
    direct: { production: direct[0], tests: direct[1] }, indirect: { production: indirect[0], tests: indirect[1] }, possible: { production: maybe[0], tests: maybe[1] },
  });
  if (usedBy) expect(found.usedBy.items.map(i => short(i.id) + (i.test ? " test" : ""))).toEqual(usedBy);
  // A list is never alone: an empty one comes with numbers and a note.
  expect(found.usedBy).toMatchObject({ count: found.usedBy.items.length, totalFound: found.usedBy.items.length, truncated: false });
  // A zero is what the analysis found, never more: the note says what it does not see.
  if (found.usedBy.count === 0) expect(found.note).toMatch(/No relation in the project leads to it: \d+ files were related.*Uses by text .* are not seen\./);
  if (possible) expect(found.possible?.items.map(i => `${short(i.id)} via ${short(i.via!)}`)).toEqual(possible);
  else expect(found.possible).toBeUndefined();
  if (implementations) expect(found.implementations?.items.map(i => short(i.id))).toEqual(implementations);
  for (const words of note) expect(found.note).toContain(words);
  if (state) expect(found.completeness.state).toBe(state);
  if (found.note) expect(Object.keys(found)[0]).toBe("note");
}, 60_000);

test("250 calls in one function are one entry with the whole count, the first 20 lines and how many more", async () => {
  const calls = Array.from({ length: 250 }, () => "  f();").join("\n");
  const index = await indexOf(project({ "a.ts": "export function f() {}\n", "b.ts": `import { f } from './a';\nexport function g() {\n${calls}\n}\n` }));
  const found = answer(index, { tool: "find_usages", symbol: "f" }) as Usages;
  expect(found.usedBy.items).toEqual([{ id: "m:p|b#g", file: "b.ts", line: 2, kind: "call", count: 250, lines: Array.from({ length: 20 }, (_, i) => i + 3), moreLines: 230 }]);
  expect(LINES_KEPT).toBe(MAX_LINES);
}, 60_000);

test("a file without relations makes every answer a lower bound, with the reason; never a bare zero", async () => {
  const root = project({ "a.ts": "export function f() {}\n", "b.ts": "export const y = 1;\n" });
  const analysis = await analyze(root);
  const model = buildModel(analysis, { providerVersion: "0.0.0", analyzedAt: new Date("2026-01-01T00:00:00Z"), stamp: undefined }) as Model;
  // As if the compiler had given up on b.ts.
  const lost = new QueryIndex(model, { ...analysis, related: { ...analysis.related, unrelated: ["b.ts"] } });
  const found = answer(lost, { tool: "find_usages", symbol: "f" }) as Usages;
  expect(found.usedBy.totalFound).toBe(0);
  expect(found.completeness).toEqual({ state: "lowerBound", reasons: ["1 file has no relations: the compiler gave up on it or took too long."] });
  expect(found.note).toContain("No relation in the project leads to it");
}, 60_000);

test("a symbol that names several or none gives no list but candidates or the nearest name", async () => {
  const index = await indexOf(project({ "a.ts": "export function save() {}\n", "b.ts": "export function save() {}\n" }));
  expect(answer(index, { tool: "find_usages", symbol: "save" })).toMatchObject({
    note: "Several symbols match. Pass one of the ids as symbol.", resolved: false, candidates: { count: 2, totalFound: 2, items: [{ id: "m:p|a#save" }, { id: "m:p|b#save" }] },
  });
  expect(answer(index, { tool: "find_usages", symbol: "sav" })).toEqual({
    note: 'Nothing is declared as "sav". The nearest declared name is save. Use find_symbol to search by a part of the name.', resolved: false, nearest: "save",
  });
}, 60_000);

test("over MCP: find_usages lists the users of a symbol of the shop with their lines", async () => {
  const shop = shopCopy(temp, "served");
  const { client, close } = await oldClient();
  try {
    const found = answerOf(await client.callTool({ name: "find_usages", arguments: { symbol: "calculateTotal", sessionId: shop } }));
    const { items } = found.usedBy as { items: Item[] };
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) expect(item.lines?.length).toBeGreaterThan(0);
    expect(found.symbol).toMatchObject({ name: "calculateTotal" });
    expect(errorOf(await client.callTool({ name: "find_usages", arguments: { symbol: "calculateTotal", kind: "member" } }))).toBe("Unknown argument: kind. find_usages takes symbol, sessionId, limit.");
  } finally {
    await close();
  }
}, 120_000);
