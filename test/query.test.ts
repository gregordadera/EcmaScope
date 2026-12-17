import { afterAll, expect, test } from "vitest";
import type { QueryIndex } from "../src/query/index.ts";
import { resolve } from "../src/query/resolve.ts";
import { CASES, CONTROLS, REFERENCES } from "./cases.ts";
import { indexOf, shopCopy } from "./queries.ts";
import { TempFolder } from "./temp.ts";

const temp = new TempFolder();
afterAll(() => temp.remove());

let projects = 0;
const indexOfFiles = (files: Record<string, string>) => indexOf(temp.project({ "package.json": '{"name":"p"}', ...files }, `project ${++projects}`));

// ---- the index and the model say the same ----

/** The index added up as the model adds up relations: between members by kind, and between the types they belong to. */
function difference(index: QueryIndex): { onlyInModel: string[]; onlyInIndex: string[] } {
  const { model } = index;
  const typeOf = new Map([...model.types.map(t => [t.id, t.id] as const), ...model.members.map(m => [m.id, m.type] as const)]);
  const members = new Map<string, number>(), types = new Map<string, number>();
  const add = (map: Map<string, number>, key: string, n: number) => map.set(key, (map.get(key) ?? 0) + n);
  for (const u of index.all()) {
    const a = typeOf.get(u.user)!, b = typeOf.get(u.target)!;
    if (a !== b) add(types, `${a} -> ${b} ${u.kind}`, u.count);
    if (u.user.startsWith("m:") && u.target.startsWith("m:") && u.kind !== "inherit") add(members, `${u.user} -> ${u.target} ${u.kind}`, u.count);
  }
  const inModel = [
    ...model.edges.map(e => `type ${e.from} -> ${e.to} ${e.kind} ${e.count}`),
    ...model.memberEdgesCompact.rows.map(([f, t, k, n]) => `member ${model.members[f]!.id} -> ${model.members[t]!.id} ${model.memberEdgesCompact.kinds[k]} ${n}`),
  ];
  const inIndex = [...[...types].map(([k, n]) => `type ${k} ${n}`), ...[...members].map(([k, n]) => `member ${k} ${n}`)];
  return { onlyInModel: inModel.filter(x => !inIndex.includes(x)), onlyInIndex: inIndex.filter(x => !inModel.includes(x)) };
}

test("the index of the shop counts what its model counts, and nothing more", async () => {
  const index = await indexOf(shopCopy(temp));
  expect(index.model.memberEdgesCompact.rows.length).toBeGreaterThan(5);
  expect(difference(index)).toEqual({ onlyInModel: [], onlyInIndex: [] });
}, 60_000);

test("the index of the workspace of ID cases counts what its model counts", async () => {
  const index = await indexOf(temp.project(CASES, "cases"));
  expect(difference(index)).toEqual({ onlyInModel: [], onlyInIndex: [] });
}, 60_000);

test.each([...REFERENCES, ...CONTROLS])("the index counts what the model counts: $form", async ({ files }) => {
  expect(difference(await indexOfFiles(files))).toEqual({ onlyInModel: [], onlyInIndex: [] });
}, 60_000);

// ---- what symbol names ----

const CART = "@example/shop|src/orders/cart";

test("each way of writing a symbol finds it, a static member also without its (static)", async () => {
  const index = await indexOf(shopCopy(temp, "forms"));
  const id = (symbol: string) => {
    const found = resolve(index, symbol);
    return "found" in found ? found.found.id : found;
  };
  for (const symbol of [`m:${CART}#Cart.add`, `${CART}#Cart.add`, "orders/cart#Cart.add", "src/orders/cart#Cart.add", "Cart.add"]) {
    expect(id(symbol), symbol).toBe(`m:${CART}#Cart.add`);
  }
  for (const symbol of [`m:${CART}#Cart.empty(static)`, `m:${CART}#Cart.empty`, `${CART}#Cart.empty`, "cart#Cart.empty", "Cart.empty", "Cart.empty(static)", "empty"]) {
    expect(id(symbol), symbol).toBe(`m:${CART}#Cart.empty(static)`);
  }
  expect(id(`t:${CART}#Cart`)).toBe(`t:${CART}#Cart`);
  expect(id(`${CART}#Cart`)).toBe(`t:${CART}#Cart`);
  expect(id("Cart")).toBe(`t:${CART}#Cart`);
  expect(id("calculateTotal")).toBe("m:@example/shop|src/orders/pricing#calculateTotal");
  // A module by the end of its path, or by its whole qualified name.
  expect(id("orders/cart")).toBe(`t:${CART}`);
  expect(id(CART)).toBe(`t:${CART}`);
  // The end of a path counts from a folder, not from inside a name.
  expect(id("rders/cart#Cart")).toEqual({ nearest: "Cart" });
  // Upper and lower case as written; a name that is not there gives the nearest one.
  expect(id("cart.add")).toEqual({ nearest: "add" });
  expect(id("Crat")).toEqual({ nearest: "Cart" });
  expect(id("zzzzzzzzzz")).toEqual({ nearest: undefined });
}, 60_000);

test("a name that several declarations have gives candidates, never one of them", async () => {
  const index = await indexOf(shopCopy(temp, "several"));
  const found = resolve(index, "cart");
  expect("candidates" in found && found.candidates.map(n => n.id)).toEqual(["m:@example/shop|src/main#cart", `t:${CART}`]);
}, 60_000);

test("a hundred pages give a hundred candidates", async () => {
  const files: Record<string, string> = { "package.json": '{"name":"web"}', "next.config.js": "module.exports = {};\n" };
  for (let i = 0; i < 100; i++) files[`app/p${i}/page.tsx`] = "export default function Page() { return <a />; }\n";
  const index = await indexOf(temp.project(files, "pages"));
  const found = resolve(index, "page");
  expect("candidates" in found && found.candidates.length).toBe(100);
  expect("found" in resolve(index, "p7/page")).toBe(true);
}, 60_000);
