import { afterAll, expect, test } from "vitest";
import { answer } from "../src/query/answers.ts";
import { answerOf, errorOf, oldClient } from "./mcp.ts";
import { indexOf, shopCopy } from "./queries.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

const ranked = {
  "package.json": '{"name":"p"}',
  "src/save.ts": "export function autosave() {}\nexport function saveAll() {}\nexport function save() {}\nfunction save2() {}\nexport class Saver { save() {} }\n",
  "test/save.test.ts": "export function save() {}\n",
  "src/page.svelte": "<p>not read</p>\n",
};

test("exact names first, then those that start with it, then the rest; production before tests, public before internal", async () => {
  const index = await indexOf(temp.project(ranked, "ranked"));
  const found = answer(index, { tool: "find_symbol", symbol: "SAVE" }) as { symbols: { items: { id: string; test?: true }[] } };
  expect(found.symbols.items.map(i => i.id.replace(/^[tm]:p\|/, "") + (i.test ? " test" : ""))).toEqual([
    "src/save", "src/save#save", "src/save#Saver.save", "test/save.test#save test",
    "src/save#save2", "src/save#Saver", "src/save#saveAll", "test/save.test test", "src/save#autosave",
  ]);
}, 60_000);

test("kind keeps to types or to members, and Type.member searches by the key", async () => {
  const index = await indexOf(shopCopy(temp));
  const ids = (request: object) => (answer(index, { tool: "find_symbol", ...request } as never) as { symbols: { items: { id: string }[] } }).symbols.items.map(i => i.id);
  expect(ids({ symbol: "cart", kind: "type" })).toEqual(["t:@example/shop|src/orders/cart", "t:@example/shop|src/orders/cart#Cart", "t:@example/shop|test/cart.test"]);
  expect(ids({ symbol: "cart", kind: "member" })).toEqual(["m:@example/shop|src/main#cart"]);
  expect(ids({ symbol: "Cart.empty" })).toEqual(["m:@example/shop|src/orders/cart#Cart.empty(static)"]);
  expect(ids({ symbol: "cart.e" })).toEqual(["m:@example/shop|src/orders/cart#Cart.empty(static)"]);
  // A form of an ID names what it names.
  expect(ids({ symbol: "orders/cart#Cart.add" })).toEqual(["m:@example/shop|src/orders/cart#Cart.add"]);
}, 60_000);

test("limit cuts the list and says how many there are; every item has id, kind, file, line and access", async () => {
  const index = await indexOf(shopCopy(temp, "limit"));
  const found = answer(index, { tool: "find_symbol", symbol: "a", limit: 2 }) as { symbols: { items: Record<string, unknown>[]; count: number; totalFound: number; truncated: boolean } };
  expect(found.symbols.count).toBe(2);
  expect(found.symbols.items).toHaveLength(2);
  expect(found.symbols.totalFound).toBeGreaterThan(10);
  expect(found.symbols.truncated).toBe(true);
  const add = (answer(index, { tool: "find_symbol", symbol: "Cart.add" }) as { symbols: { items: Record<string, unknown>[] } }).symbols.items[0];
  expect(add).toEqual({ id: "m:@example/shop|src/orders/cart#Cart.add", kind: "method", name: "add", file: "src/orders/cart.ts", line: 39, access: "public", signature: expect.any(String) });
}, 60_000);

test("no match: resolved false, the nearest name, and a note that says what was not searched", async () => {
  const index = await indexOf(temp.project(ranked, "none"));
  const found = answer(index, { tool: "find_symbol", symbol: "Svaer" }) as Record<string, unknown>;
  expect(Object.keys(found)[0]).toBe("note");
  expect(found).toMatchObject({ resolved: false, nearest: "Saver", symbols: { items: [], count: 0, totalFound: 0, truncated: false } });
  expect(found.note).toContain("Saver");
  expect(found.note).toContain(".svelte file is not read yet");
  expect(found.completeness).toEqual({ state: "lowerBound", reasons: ["1 .svelte file is not read yet."] });
}, 60_000);

test("over MCP: find_symbol on the one loaded project, sessionId left out; refusals say what to pass", async () => {
  const shop = shopCopy(temp, "served");
  const { client, close } = await oldClient();
  try {
    expect(errorOf(await client.callTool({ name: "find_symbol", arguments: { symbol: "Cart" } }))).toBe("No project is loaded. Pass sessionId: the absolute path of a folder, a package.json or a tsconfig.json.");
    const first = answerOf(await client.callTool({ name: "find_symbol", arguments: { symbol: "Cart", sessionId: shop, kind: "type" } }));
    expect((first.symbols as { items: { id: string }[] }).items.map(i => i.id)).toContain("t:@example/shop|src/orders/cart#Cart");
    const again = answerOf(await client.callTool({ name: "find_symbol", arguments: { symbol: "calculateTotal" } }));
    expect((again.symbols as { totalFound: number }).totalFound).toBe(1);
    expect(errorOf(await client.callTool({ name: "find_symbol", arguments: { query: "Cart" } }))).toBe("Unknown argument: query. find_symbol takes symbol, sessionId, kind, limit.");
    expect(errorOf(await client.callTool({ name: "find_symbol", arguments: { symbol: "Cart", limit: 0 } }))).toBe("limit must be a whole number between 1 and 100.");
    expect(errorOf(await client.callTool({ name: "find_symbol", arguments: { symbol: "Cart", kind: "class" } }))).toBe("kind must be one of: type, member.");
    expect(errorOf(await client.callTool({ name: "find_symbol", arguments: { symbol: "Cart", sessionId: "shop" } }))).toBe("sessionId must be an absolute path: of a folder, a package.json or a tsconfig.json.");
    // A second project: now one of them has to be named.
    await client.callTool({ name: "find_symbol", arguments: { symbol: "Cart", sessionId: shopCopy(temp, "second") } });
    expect(errorOf(await client.callTool({ name: "find_symbol", arguments: { symbol: "Cart" } }))).toMatch(/^2 projects are loaded\. Pass sessionId, one of: .*served.*second/);
  } finally {
    await close();
  }
}, 120_000);
