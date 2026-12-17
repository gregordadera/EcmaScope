import { afterAll, beforeAll, expect, test } from "vitest";
import { answer } from "../src/query/answers.ts";
import type { QueryIndex } from "../src/query/index.ts";
import { resolve } from "../src/query/resolve.ts";
import { answerOf, oldClient } from "./mcp.ts";
import { indexOf, shopCopy } from "./queries.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

const shop = {
  "package.json": '{"name":"p"}',
  "src/cart.ts": [
    "export class Basket { add(item: string) {} }",
    "/** Holds the items of one order. */",
    '// @ai caution="Format is shared with the backend"',
    "export class Cart extends Basket {",
    "  static empty() { return new Cart(); }",
    "  override add(item: string) { if (item) total(); }",
    "  /** @deprecated use add */",
    "  put(item: string) { this.add(item); }",
    "}",
    "export class Special extends Cart {}",
    "export function total() { return 1; }",
    "",
  ].join("\n"),
  "src/shop.ts": "import { Cart } from './cart';\nexport function checkout(c: Cart) { c.add('x'); Cart.empty(); }\n",
  "src/legacy.js": "export class Legacy { run() { return 1; } }\n",
  "src/legacy.d.ts": "export declare class Legacy {\n  run(): number;\n}\n",
  "test/cart.test.ts": "import { Cart } from '../src/cart';\nexport function check() { new Cart().put('x'); }\n",
};

let index: QueryIndex;
beforeAll(async () => {
  index = await indexOf(temp.project(shop, "shop"));
}, 120_000);

const describe = (symbol: string) => answer(index, { tool: "describe_symbol", symbol }) as Record<string, unknown>;

test("a type: where it stands, what it says of itself, its members, what it inherits and who uses it", () => {
  const cart = describe("Cart");
  expect(cart).toMatchObject({
    symbol: { id: "t:p|src/cart#Cart", qualifiedName: "p|src/cart#Cart", kind: "class", name: "Cart", access: "internal", project: "p" },
    file: "src/cart.ts", line: 4, span: { start: 4, end: 9 },
    summary: "Holds the items of one order.",
    notes: [{ kind: "caution", text: "Format is shared with the backend", file: "src/cart.ts", line: 3 }],
    members: { count: 3, totalFound: 3, truncated: false },
    inherits: ["t:p|src/cart#Basket"],
    inheritedBy: { items: [{ id: "t:p|src/cart#Special" }], count: 1, totalFound: 1, truncated: false },
    users: { direct: { production: 3, tests: 1 }, indirect: { production: 0, tests: 0 }, possible: { production: 0, tests: 0 } },
    next: "find_usages lists every user with its lines.",
  });
  expect((cart.members as { items: { id: string }[] }).items.map(m => m.id)).toEqual(["m:p|src/cart#Cart.empty(static)", "m:p|src/cart#Cart.add", "m:p|src/cart#Cart.put"]);
  // What it uses: its own members are not among them.
  expect((cart.uses as { top: { id: string; kind: string }[] }).top).toEqual([
    { id: "m:p|src/cart#total", kind: "call", count: 1 }, { id: "t:p|src/cart#Basket", kind: "inherit", count: 1 },
  ]);
  expect((cart.usedBy as { top: Record<string, unknown>[] }).top.map(u => u.id)).toEqual(["t:p|src/cart#Special", "m:p|src/shop#checkout", "m:p|src/cart#Cart.empty(static)", "m:p|test/cart.test#check"]);
  for (const user of (cart.usedBy as { top: Record<string, unknown>[] }).top) expect(user.lines).toBeUndefined();
  expect(cart.usersOfMembers).toEqual({ production: 1, tests: 1 });
  expect(JSON.stringify(cart)).not.toContain("null");
});

test("a member: its signature, complexity and type instead of members; a static member by either name", () => {
  expect(describe("Cart.add")).toMatchObject({
    symbol: { id: "m:p|src/cart#Cart.add", kind: "method", name: "add", access: "public" },
    file: "src/cart.ts", line: 6, signature: "override add(item: string)", complexity: 2, type: "t:p|src/cart#Cart",
    users: { direct: { production: 2, tests: 0 }, indirect: { production: 0, tests: 1 } },
  });
  expect(describe("Cart.add").members).toBeUndefined();
  const put = describe("Cart.put");
  expect(put.notes).toEqual([{ kind: "obsolete", text: "use add", via: "@deprecated", file: "src/cart.ts", line: 7 }]);
  expect(describe("Cart.empty")).toMatchObject({ symbol: { id: "m:p|src/cart#Cart.empty(static)" }, modifiers: ["static"] });
  expect(describe("m:p|src/cart#Cart.empty(static)").symbol).toEqual(describe("Cart.empty").symbol);
});

test("a module: its declarations as members, and how many use them", () => {
  const cart = describe("src/cart");
  expect(cart).toMatchObject({ symbol: { id: "t:p|src/cart", kind: "module", name: "cart" }, file: "src/cart.ts", line: 1 });
  expect((cart.members as { items: { id: string }[] }).items.map(m => m.id)).toContain("m:p|src/cart#total");
  expect(cart.usersOfMembers).toEqual({ production: 1, tests: 0 });
});

test("a type in two files names both", () => {
  const legacy = describe("Legacy");
  expect(legacy).toMatchObject({ symbol: { id: "t:p|src/legacy#Legacy" }, file: "src/legacy.js" });
  expect(legacy.files).toEqual([{ file: "src/legacy.js", start: 1, end: 1 }, { file: "src/legacy.d.ts", start: 1, end: 3 }]);
});

test("every id an answer names is taken again by every tool", () => {
  const ids = new Set<string>();
  const collect = (value: unknown): void => {
    if (typeof value === "string" && /^[tm]:/.test(value)) ids.add(value);
    else if (value && typeof value === "object") for (const v of Object.values(value)) collect(v);
  };
  for (const symbol of ["Cart", "Cart.add", "Cart.empty", "src/cart", "Legacy", "total", "checkout"]) {
    collect(describe(symbol));
    collect(answer(index, { tool: "find_usages", symbol }));
    collect(answer(index, { tool: "find_symbol", symbol }));
  }
  expect(ids.size).toBeGreaterThan(10);
  for (const id of ids) {
    expect(resolve(index, id)).toEqual({ found: index.node(id) });
    expect(describe(id).symbol).toMatchObject({ id });
    expect((answer(index, { tool: "find_usages", symbol: id }) as { symbol: { id: string } }).symbol.id).toBe(id);
    expect((answer(index, { tool: "find_symbol", symbol: id }) as { symbols: { items: { id: string }[] } }).symbols.items.map(i => i.id)).toEqual([id]);
  }
});

test("a name of several gives candidates, a wrong one the nearest", () => {
  expect(describe("add")).toMatchObject({ resolved: false, candidates: { totalFound: 2 } });
  expect(describe("Crat")).toMatchObject({ resolved: false, nearest: "Cart" });
});

test("over MCP: describe_symbol of the shop's Cart", async () => {
  const served = shopCopy(temp, "served");
  const { client, close } = await oldClient();
  try {
    const found = answerOf(await client.callTool({ name: "describe_symbol", arguments: { symbol: "Cart", sessionId: served } }));
    expect(found.symbol).toMatchObject({ id: "t:@example/shop|src/orders/cart#Cart" });
    expect((found.members as { count: number }).count).toBeGreaterThan(0);
  } finally {
    await close();
  }
}, 120_000);
