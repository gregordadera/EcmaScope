# What a model looks like

A short tour of the model of `test/fixtures/shop`, a small TypeScript project with a React page, written by

```sh
ecmascope export test/fixtures/shop --out shop.model.json
```

```
shop.model.json: 2 projects, 15 types, 39 members, 50 relations
warning: 3 imported packages are not installed; relations that need their types are missing: react, react-dom, vitest
warning: 7 of 27 calls (26 %) lead to something that could not be found, and have no relation: 2 on a value of type any or unknown, 5 of an import that leads nowhere.
warning: 1 of 27 calls (4 %) are of parameters and functions declared inside another; they stay inside it and have no relation.
```

The warnings are expected: the shop is not installed, so the types of React and Vitest are unknown. The model is
complete without them; only calls into those packages have no target.

The format is [`codecivitas.model/0.1`](https://github.com/gregordadera/CodeCivitas/blob/main/schema/README.md);
[mapping.md](mapping.md) says what becomes what. The excerpts below are cut (`…`), the rest is as written.

## Source

```json
{
  "schema": "codecivitas.model/0.1",
  "source": {
    "provider": "ecmascope",
    "providerVersion": "0.1.0",
    "solution": "shop",
    "mappingVersion": 1,
    "revision": "r2:a4ec8d2b66109f27ab0267aa8ceea05e-035c64842b6c1beee590ebfe41d3b751",
    "buildInputs": "sha256:a4ec8d2b66109f27ab0267aa8ceea05eb4449616bc031afb11d010667f7ae5db",
    "counts": { "projects": 2, "types": 15, "members": 39, "edges": 18, "memberEdges": 32 },
    "analyzedAt": "2026-12-17T09:00:00.000Z",
    "parts": ["members", "memberEdgesCompact", "notes", "summaries", "httpCalls"]
  },
  …
}
```

`revision` changes exactly when the model would; an agent passes it back as `unlessRevision` to skip an export of an
unchanged project. `mappingVersion` names the rules of [mapping.md](mapping.md) the IDs were built by.

## Projects

Every npm package is a project; its test files are a project of their own.

```json
"projects": [
  { "id": "p:@example/shop", "name": "@example/shop", "path": "package.json", "folder": null, "isTest": false,
    "analyzed": true, "language": "typescript", "publicApi": { "value": "internal", "source": "explicit" } },
  { "id": "p:@example/shop.test", "name": "@example/shop.test", "path": "package.json", "folder": null, "isTest": true,
    "analyzed": true, "language": "typescript", "outputKind": "test" }
]
```

## A type

The class `Cart` in `src/orders/cart.ts`, with the note of its author and the first sentence of its documentation:

```ts
/**
 * The lines one customer is about to buy. Prices are added up when asked.
 * @ai caution="The checkout service reads its fields by name" role="Aggregate"
 */
export class Cart extends Basket<OrderLine> implements Order {
```

```json
{
  "id": "t:@example/shop|src/orders/cart#Cart",
  "project": "p:@example/shop",
  "ns": "src.orders",
  "name": "Cart",
  "qualifiedName": "@example/shop|src/orders/cart#Cart",
  "kind": "class",
  "access": "internal",
  "outer": null,
  "files": [{ "path": "src/orders/cart.ts", "start": 13, "end": 51 }],
  "generated": false,
  "metrics": { "loc": 29, "members": 11, "methods": 7, "complexity": 9 },
  "notes": [{ "kind": "caution", "text": "The checkout service reads its fields by name", "form": "comment", "file": 0, "line": 11 }],
  "aiTags": { "role": "Aggregate" },
  "summary": "The lines one customer is about to buy.",
  "role": { "value": "Aggregate", "source": "explicit" }
}
```

`access` is `internal`: `Cart` is exported from its file, but the package does not offer it to others (see Access in
[mapping.md](mapping.md#what-becomes-what)).

## Members

```json
{
  "id": "m:@example/shop|src/orders/cart#Cart.total",
  "type": "t:@example/shop|src/orders/cart#Cart",
  "name": "total",
  "kind": "method",
  "access": "public",
  "file": 0,
  "start": 48,
  "end": 50,
  "loc": 3,
  "complexity": 2,
  "signature": "total(): number"
},
{
  "id": "m:@example/shop|src/orders/cart#Cart.empty(static)",
  "name": "empty",
  "kind": "method",
  "modifiers": ["static"],
  "signature": "static empty(): Cart",
  "notes": [{ "kind": "keep", "text": "Called by the checkout page through its name", "form": "comment", "file": 0, "line": 14 }],
  …
}
```

## Relations

Between types, with the number of places in the code:

```json
"edges": [
  { "from": "t:@example/shop|src/orders/cart#Cart", "to": "t:@example/shop|src/orders/cart#Basket", "kind": "inherit", "count": 1 },
  { "from": "t:@example/shop|src/orders/cart#Cart", "to": "t:@example/shop|src/orders/order#Order", "kind": "inherit", "count": 1 },
  { "from": "t:@example/shop|src/orders/cart#Cart", "to": "t:@example/shop|src/orders/order#OrderLine", "kind": "use", "count": 5 },
  { "from": "t:@example/shop|src/orders/cart#Cart", "to": "t:@example/shop|src/orders/pricing", "kind": "call", "count": 1 },
  { "from": "t:@example/shop|test/cart.test", "to": "t:@example/shop|src/orders/cart#Cart", "kind": "call", "count": 3 },
  …
]
```

`src/orders/pricing` without a `#` is the module itself: `calculateTotal` is a function of the file, a member of its
module.

Between members, in a compact table: each row is `[from, to, kind, count]`, `from` and `to` are positions in
`members`, `kind` a position in `kinds`.

```json
"memberEdgesCompact": {
  "kinds": ["call", "use"],
  "rows": [ …, [18, 8, 1, 1], [18, 31, 0, 1], … ]
}
```

Member 18 is `Cart.total`. It uses member 8, the private field `Cart.#discount`, and calls member 31,
`calculateTotal` in `src/orders/pricing`:

```ts
total(): number {
  return calculateTotal(this) - (this.#discount ?? 0);
}
```

## HTTP calls

The shop sends no HTTP request, so the part `httpCalls` in `analyses` says that it looked and found none:

```json
"httpCalls": { "version": 1, "total": 0, "cap": 5000, "byClient": {}, "items": [], … }
```

With calls, each entry names the client, the verb, the path as far as the code fixes it, the member around it and the
line; [mapping.md](mapping.md#outgoing-http-calls) has the rules.
